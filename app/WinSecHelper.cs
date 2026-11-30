// Native Windows DPAPI and owner-only ACL helper (replaces slow PowerShell cold-starts).
// Built alongside DSHProxy.exe with .NET Framework 4.8 (C# 5) with no extra assembly references.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

internal static class WinSecHelper
{
    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int cbData;
        public IntPtr pbData;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptProtectData(
        ref DataBlob pDataIn,
        string szDataDescr,
        IntPtr pOptionalEntropy,
        IntPtr pvReserved,
        IntPtr pPromptStruct,
        int dwFlags,
        out DataBlob pDataOut);

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CryptUnprotectData(
        ref DataBlob pDataIn,
        IntPtr ppszDataDescr,
        IntPtr pOptionalEntropy,
        IntPtr pvReserved,
        IntPtr pPromptStruct,
        int dwFlags,
        out DataBlob pDataOut);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr hMem);

    private const int CRYPTPROTECT_UI_FORBIDDEN = 0x1;

    private static byte[] Protect(byte[] plain)
    {
        var input = new DataBlob { cbData = plain.Length, pbData = Marshal.AllocHGlobal(plain.Length) };
        var output = new DataBlob();
        try
        {
            Marshal.Copy(plain, 0, input.pbData, plain.Length);
            if (!CryptProtectData(ref input, null, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, CRYPTPROTECT_UI_FORBIDDEN, out output))
                throw new InvalidOperationException("CryptProtectData failed");
            var bytes = new byte[output.cbData];
            Marshal.Copy(output.pbData, bytes, 0, output.cbData);
            return bytes;
        }
        finally
        {
            Marshal.FreeHGlobal(input.pbData);
            if (output.pbData != IntPtr.Zero) LocalFree(output.pbData);
        }
    }

    private static byte[] Unprotect(byte[] encrypted)
    {
        var input = new DataBlob { cbData = encrypted.Length, pbData = Marshal.AllocHGlobal(encrypted.Length) };
        var output = new DataBlob();
        try
        {
            Marshal.Copy(encrypted, 0, input.pbData, encrypted.Length);
            if (!CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, CRYPTPROTECT_UI_FORBIDDEN, out output))
                throw new InvalidOperationException("CryptUnprotectData failed");
            var bytes = new byte[output.cbData];
            Marshal.Copy(output.pbData, bytes, 0, output.cbData);
            return bytes;
        }
        finally
        {
            Marshal.FreeHGlobal(input.pbData);
            if (output.pbData != IntPtr.Zero) LocalFree(output.pbData);
        }
    }

    private static int Main(string[] args)
    {
        if (args.Length != 1) return 2;
        try
        {
            var cmd = args[0];
            if (cmd == "protect")
            {
                var raw = Environment.GetEnvironmentVariable("DSHPROXY_DPAPI_KEY");
                if (string.IsNullOrEmpty(raw)) return 3;
                var blob = Protect(Convert.FromBase64String(raw));
                Console.WriteLine(Convert.ToBase64String(blob));
                return 0;
            }
            if (cmd == "unprotect")
            {
                var rawBlob = Environment.GetEnvironmentVariable("DSHPROXY_DPAPI_BLOB");
                var rawMask = Environment.GetEnvironmentVariable("DSHPROXY_DPAPI_MASK");
                if (string.IsNullOrEmpty(rawBlob) || string.IsNullOrEmpty(rawMask)) return 3;
                var key = Unprotect(Convert.FromBase64String(rawBlob));
                var mask = Convert.FromBase64String(rawMask);
                if (key.Length != mask.Length) return 3;
                for (var i = 0; i < key.Length; i++) key[i] = (byte)(key[i] ^ mask[i]);
                Console.WriteLine(Convert.ToBase64String(key));
                return 0;
            }
            if (cmd == "private-acl")
            {
                var file = Environment.GetEnvironmentVariable("DSHPROXY_RESERVED_OUTPUT");
                if (string.IsNullOrEmpty(file)) return 3;
                var sid = WindowsIdentity.GetCurrent().User.Value;
                var acl = File.GetAccessControl(file);
                acl.SetSecurityDescriptorSddlForm("D:P(A;;FA;;;" + sid + ")", AccessControlSections.Access);
                File.SetAccessControl(file, acl);
                return 0;
            }
            return 2;
        }
        catch
        {
            return 1;
        }
    }
}
