using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace DSHProxy
{
    // The gateway's own answer to GET <origin>/dshproxy/status. It needs no
    // token and starts no process, so it is what the window asks every few
    // seconds; the command line's full status is kept for when something changed.
    internal static class GatewayStatus
    {
        private const int MaxBytes = 1024 * 1024;

        // A listener on this computer takes a connection at once, however busy
        // the program behind it is. Windows, though, spends two seconds finding
        // out that nothing is listening. So a connection that is not there
        // after this long means there is no gateway, and the window can say so
        // seconds earlier.
        private const int ConnectMs = 400;

        // The body of the answer, or null when the gateway did not give one in
        // time: nothing listening, a slow answer, or anything but HTTP 200.
        // Plain sockets, because the answer is asked for every few seconds.
        public static string Read(string origin, int timeoutMs)
        {
            try
            {
                Uri address;
                if (!Uri.TryCreate(origin, UriKind.Absolute, out address) || address.Scheme != Uri.UriSchemeHttp) return null;
                var clock = Stopwatch.StartNew();
                foreach (var ip in Addresses(address.DnsSafeHost))
                {
                    var body = Ask(ip, address, timeoutMs, clock);
                    if (body != null) return body;
                    if (clock.ElapsedMilliseconds >= timeoutMs) break;
                }
                return null;
            }
            catch (System.Net.Sockets.SocketException) { return null; }
            catch (IOException) { return null; }
            catch (ObjectDisposedException) { return null; }
            catch (ArgumentException) { return null; }
            catch (FormatException) { return null; }
            catch (OverflowException) { return null; }
        }

        // The settings allow 127.0.0.1, ::1 and localhost. The last one is a
        // name, and the gateway listens on whichever address it resolves to.
        private static IPAddress[] Addresses(string host)
        {
            IPAddress ip;
            if (IPAddress.TryParse(host, out ip)) return new[] { ip };
            return Dns.GetHostAddresses(host);
        }

        private static string Ask(IPAddress ip, Uri address, int timeoutMs, Stopwatch clock)
        {
            using (var socket = new System.Net.Sockets.Socket(ip.AddressFamily, System.Net.Sockets.SocketType.Stream, System.Net.Sockets.ProtocolType.Tcp))
            {
                socket.NoDelay = true;
                socket.Blocking = false;
                try { socket.Connect(new IPEndPoint(ip, address.Port)); }
                catch (System.Net.Sockets.SocketException error)
                {
                    if (error.SocketErrorCode != System.Net.Sockets.SocketError.WouldBlock && error.SocketErrorCode != System.Net.Sockets.SocketError.InProgress) return null;
                }
                var wait = Math.Min(IPAddress.IsLoopback(ip) ? ConnectMs : timeoutMs, timeoutMs - (int)clock.ElapsedMilliseconds);
                if (wait <= 0 || !socket.Poll(wait * 1000, System.Net.Sockets.SelectMode.SelectWrite)) return null;
                socket.Blocking = true;
                socket.SendTimeout = timeoutMs;
                // One connection for each check, so none is left open on the
                // gateway between checks.
                socket.Send(Encoding.ASCII.GetBytes("GET /dshproxy/status HTTP/1.1\r\nHost: " + address.Authority + "\r\nAccept: application/json\r\nConnection: close\r\n\r\n"));
                using (var answer = new MemoryStream())
                {
                    var buffer = new byte[8192];
                    while (true)
                    {
                        var left = timeoutMs - (int)clock.ElapsedMilliseconds;
                        if (left <= 0) return null;
                        socket.ReceiveTimeout = left;
                        var read = socket.Receive(buffer);
                        var ended = read <= 0;
                        if (!ended)
                        {
                            if (answer.Length + read > MaxBytes) return null;
                            answer.Write(buffer, 0, read);
                        }
                        string body;
                        if (Whole(answer.GetBuffer(), (int)answer.Length, ended, out body)) return body;
                        if (ended) return null;
                    }
                }
            }
        }

        // Reads an HTTP answer received so far. True when it can be judged:
        // `body` is then its body, or null when it is not a whole 200 answer.
        // False when more has to arrive first. `ended` says the gateway has
        // closed the connection.
        public static bool Whole(byte[] data, int length, bool ended, out string body)
        {
            body = null;
            var head = Find(data, 0, length, true);
            if (head < 0) return ended;
            var lines = Encoding.ASCII.GetString(data, 0, head).Split(new[] { "\r\n" }, StringSplitOptions.None);
            var first = lines[0].Split(' ');
            if (first.Length < 2 || !first[0].StartsWith("HTTP/1.", StringComparison.Ordinal) || first[1] != "200") return true;
            var declared = -1;
            var chunked = false;
            for (var index = 1; index < lines.Length; index++)
            {
                var colon = lines[index].IndexOf(':');
                if (colon < 0) continue;
                var name = lines[index].Substring(0, colon).Trim();
                var value = lines[index].Substring(colon + 1).Trim();
                if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
                {
                    if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out declared) || declared > MaxBytes) return true;
                }
                else if (name.Equals("Transfer-Encoding", StringComparison.OrdinalIgnoreCase)) chunked = value.IndexOf("chunked", StringComparison.OrdinalIgnoreCase) >= 0;
            }
            var start = head + 4;
            if (chunked)
            {
                using (var joined = new MemoryStream())
                {
                    var at = start;
                    while (true)
                    {
                        var lineEnd = Find(data, at, length, false);
                        if (lineEnd < 0) return ended;
                        var sizeText = Encoding.ASCII.GetString(data, at, lineEnd - at);
                        var semicolon = sizeText.IndexOf(';');
                        if (semicolon >= 0) sizeText = sizeText.Substring(0, semicolon);
                        int size;
                        if (!int.TryParse(sizeText.Trim(), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out size) || size < 0 || size > MaxBytes) return true;
                        at = lineEnd + 2;
                        if (size == 0)
                        {
                            body = Encoding.UTF8.GetString(joined.GetBuffer(), 0, (int)joined.Length);
                            return true;
                        }
                        if (at + size + 2 > length) return ended;
                        joined.Write(data, at, size);
                        at += size + 2;
                    }
                }
            }
            if (declared >= 0)
            {
                if (length - start < declared) return ended;
                body = Encoding.UTF8.GetString(data, start, declared);
                return true;
            }
            // Neither says where the body ends: it ends with the connection.
            if (!ended) return false;
            body = Encoding.UTF8.GetString(data, start, length - start);
            return true;
        }

        // Where the next line break is from `from`, or the empty line that ends
        // the headers when `blankLine` is set; -1 when it has not arrived.
        private static int Find(byte[] data, int from, int length, bool blankLine)
        {
            var need = blankLine ? 4 : 2;
            for (var index = from; index + need <= length; index++)
            {
                if (data[index] != 13 || data[index + 1] != 10) continue;
                if (!blankLine || (data[index + 2] == 13 && data[index + 3] == 10)) return index;
            }
            return -1;
        }

        // Reads an answer: the requests in flight (0 when it does not say), and
        // everything else as one text, which changes only when something other
        // than that count does. False when the answer is not a JSON object.
        public static bool Parse(string body, out int inFlight, out string print)
        {
            inFlight = 0;
            print = null;
            object parsed;
            try { parsed = Json.Serializer.DeserializeObject(body ?? ""); }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
            var status = parsed as Dictionary<string, object>;
            if (status == null) return false;
            inFlight = InFlight.Count(status);
            status.Remove("inFlight");
            print = Json.Serializer.Serialize(status);
            return true;
        }
    }
}
