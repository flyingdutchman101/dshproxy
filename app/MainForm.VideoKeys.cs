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
    internal sealed partial class MainForm
    {
        // ---------- video credentials ----------
        //
        // Video > Accounts shows the Krea sign-in and starts or ends it through
        // the separate Krea helper. Video > API keys saves, replaces and
        // removes provider keys through `dshproxy video key`. Neither a key
        // nor a sign-in is kept, logged or shown by this window. Every call
        // runs off the UI thread: one command line call at a time (videoBusy,
        // shared with the video settings) and one helper at a time (kreaBusy).
        // A preview window starts no process and reads nothing.

        private const int VideoAccountsPage = 0;
        private const int VideoKeysPage = 1;
        private readonly ListView videoAccountsList = new DarkList();
        private readonly ListView videoKeysList = new DarkList();
        private readonly Label videoAccountsStatus = new GlassLabel { ForeColor = Theme.Muted };
        private readonly Label videoKeysStatus = new GlassLabel { ForeColor = Theme.Muted };
        private ListViewItem kreaRow;
        // The billing route the Krea sign-in pays for; also the name of its logo.
        private const string KreaRoute = "krea";
        private Button kreaSignIn;
        private Button kreaSignOut;
        private Button kreaCancel;
        private Button videoKeyAdd;
        private Button videoKeyRemove;
        // What `video key list` last reported; null until it has answered.
        private List<VideoKeys.Provider> videoKeys;
        private string videoKeysNote = "Not read yet";
        // The keys page was opened while another command was out.
        private bool videoKeysWanted;
        private bool kreaBusy;
        // The sign-in that is waiting for the browser, if one is.
        private KreaLogin kreaLogin;
        private Func<string, bool> openConsentPage = Krea.Open;

        // Called when a video page comes on screen: the two credential pages
        // read their state then, and at no other time on their own.
        private void EnterVideoPage()
        {
            if (!videoMode || !IsHandleCreated || videoSections.SelectedIndex < 0 || videoSections.SelectedIndex >= tabs.TabPages.Count) return;
            if (tabs.SelectedIndex == VideoAccountsPage) ReadKreaState(null, Theme.Muted);
            else if (tabs.SelectedIndex == VideoKeysPage) ReadVideoKeys(null, false);
            else if (tabs.SelectedIndex == VideoHarnessPage) ReadHarnessSetup();
        }

        // The line under a video list: what happened last. A screen reader
        // hears it when its page is the one on screen.
        private void SetPageStatus(Label label, string text, Color color)
        {
            var changed = label.Text != text;
            SetText(label, text);
            if (label.ForeColor != color) label.ForeColor = color;
            var index = tabs.SelectedIndex;
            if (!changed || !videoMode || index >= videoPages.Count || !videoPages[index].Contains(label) || !label.IsHandleCreated) return;
            try { Announce(label, text); }
            catch (Exception) { }
        }

        private static string ClockNow()
        {
            return DateTime.Now.ToString("HH:mm:ss", CultureInfo.CurrentCulture);
        }

        // ----- API keys -----

        private VideoKeys.Provider SelectedVideoKey()
        {
            return videoKeysList.SelectedItems.Count == 0 ? null : videoKeysList.SelectedItems[0].Tag as VideoKeys.Provider;
        }

        private void UpdateVideoKeyButtons()
        {
            if (videoKeyAdd == null) return;
            var on = !videoBusy && SelectedVideoKey() != null;
            if (videoKeyAdd.Enabled != on) videoKeyAdd.Enabled = on;
            if (videoKeyRemove.Enabled != on) videoKeyRemove.Enabled = on;
        }

        private void FillVideoKeys()
        {
            var selected = SelectedVideoKey();
            var selectedId = selected == null ? null : selected.Id;
            videoKeysList.BeginUpdate();
            videoKeysList.Items.Clear();
            if (videoKeys == null)
            {
                videoKeysList.Items.Add(new ListViewItem(new[] { "Not shown", "", "", videoKeysNote }) { ForeColor = Theme.Muted });
            }
            else
            {
                foreach (var provider in videoKeys)
                {
                    var item = new ListViewItem(new[] { provider.Label, provider.Variable, VideoKeys.Units(provider, display), VideoKeys.State(provider) }) { Tag = provider, ForeColor = !provider.Saved ? Theme.Muted : provider.Readable ? Theme.Text : Theme.Warn };
                    videoKeysList.Items.Add(item);
                    if (provider.Id == selectedId) item.Selected = true;
                }
            }
            videoKeysList.EndUpdate();
            UpdateVideoKeyButtons();
        }

        // Reads which keys are saved: `dshproxy video key list`. `outcome` is
        // what a save or removal just did; it stays on the line while the list
        // is read again and after, so the list always shows what is saved and
        // the line still says what happened.
        private void ReadVideoKeys(string outcome, bool failed)
        {
            if (VideoSynthetic)
            {
                if (videoKeys == null) videoKeys = VideoKeys.Parse(VideoKeys.Sample);
                SetPageStatus(videoKeysStatus, outcome ?? "Sample rows for this preview window, not your keys. No key is read, saved or removed here.", Theme.Accent);
                FillVideoKeys();
                return;
            }
            if (videoBusy)
            {
                videoKeysWanted = true;
                return;
            }
            videoKeysWanted = false;
            SetPageStatus(videoKeysStatus, outcome == null ? "Reading which video keys are saved..." : outcome + " Reading what is saved...", outcome != null && failed ? Theme.Bad : Theme.Muted);
            VideoCommand(VideoKeys.ListCommand(), null, result =>
            {
                string failure;
                var providers = VideoKeys.Read(result, out failure);
                if (providers == null)
                {
                    // What could not be read is not shown as if it were current.
                    videoKeys = null;
                    videoKeysNote = "Could not be read";
                    SetPageStatus(videoKeysStatus, (outcome == null ? "" : outcome + " ") + "Could not read which video keys are saved: " + failure, Theme.Bad);
                    AppendLog("Video: could not read which video keys are saved: " + failure);
                }
                else
                {
                    videoKeys = providers;
                    if (outcome == null) SetPageStatus(videoKeysStatus, "Read from DSHProxy at " + ClockNow() + ". A saved key is not checked against its provider.", Theme.Muted);
                    else SetPageStatus(videoKeysStatus, outcome + " The list shows what is saved (read at " + ClockNow() + ").", failed ? Theme.Bad : Theme.Ok);
                }
                FillVideoKeys();
            });
        }

        // Saves or replaces the key of the selected provider: `dshproxy video
        // key set PROVIDER`, with the key on standard input and nowhere else.
        private void AddVideoKey()
        {
            var provider = SelectedVideoKey();
            if (provider == null) return;
            if (VideoSynthetic)
            {
                SetPageStatus(videoKeysStatus, "Sample only: no key is asked for or saved in this preview window.", Theme.Accent);
                return;
            }
            if (videoBusy) return;
            var id = provider.Id;
            var label = provider.Label;
            var key = KeyDialog.Ask(this, label);
            if (key == null) return;
            var unusable = VideoKeys.Refusal(key);
            if (unusable != null)
            {
                SetPageStatus(videoKeysStatus, "Not saved: " + unusable, Theme.Bad);
                Msg.Show(this, "The " + label + " key was not saved.\n\n" + unusable, "Video API key", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            SetPageStatus(videoKeysStatus, "Saving the " + label + " key...", Theme.Muted);
            VideoCommand(VideoKeys.SetCommand(id), key + "\n", result =>
            {
                if (VideoKeys.Saved(result, id))
                {
                    AppendLog("Video: saved the " + label + " key.");
                    ReadVideoKeys("Saved the " + label + " key. It was not checked against " + label + ".", false);
                    return;
                }
                if (result.Code == 0)
                {
                    // The command succeeded but did not answer as agreed, so
                    // what is saved is asked for rather than assumed.
                    AppendLog("Video: the " + label + " key was sent, but the answer could not be read.");
                    ReadVideoKeys("DSHProxy did not answer as expected after the " + label + " key was sent.", true);
                    return;
                }
                var refused = VideoKeys.Without(VideoSettings.Failure(result), key);
                AppendLog("Video: the " + label + " key was not saved: " + refused);
                ReadVideoKeys("Not saved: " + refused, true);
                Msg.Show(this, "The " + label + " key was not saved.\n\n" + refused + "\n\nThe list is being read again, so it shows what is saved.", "Video API key", MessageBoxButtons.OK, MessageBoxIcon.Error);
            });
        }

        // Removes the saved key of the selected provider: `dshproxy video key
        // remove PROVIDER`, after asking.
        private void RemoveVideoKey()
        {
            var provider = SelectedVideoKey();
            if (provider == null) return;
            if (VideoSynthetic)
            {
                SetPageStatus(videoKeysStatus, "Sample only: no key is removed in this preview window.", Theme.Accent);
                return;
            }
            if (videoBusy) return;
            var id = provider.Id;
            var label = provider.Label;
            if (Msg.Show(this, "Remove the saved " + label + " video key?\n\nDSHProxy's video command can then use " + label + " only with a key in " + provider.Variable + ".", "Video API key", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            SetPageStatus(videoKeysStatus, "Removing the saved " + label + " key...", Theme.Muted);
            VideoCommand(VideoKeys.RemoveCommand(id), null, result =>
            {
                if (result.Code != 0)
                {
                    var refused = VideoSettings.Failure(result);
                    AppendLog("Video: the saved " + label + " key was not removed: " + refused);
                    ReadVideoKeys("Not removed: " + refused, true);
                    Msg.Show(this, "The saved " + label + " key was not removed.\n\n" + refused + "\n\nThe list is being read again, so it shows what is saved.", "Video API key", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                var removed = VideoKeys.Removed(result, id);
                if (removed == null)
                {
                    AppendLog("Video: removal of the saved " + label + " key was asked for, but the answer could not be read.");
                    ReadVideoKeys("DSHProxy did not answer as expected when asked to remove the " + label + " key.", true);
                }
                else if (removed.Value)
                {
                    AppendLog("Video: removed the saved " + label + " key.");
                    ReadVideoKeys("Removed the saved " + label + " key.", false);
                }
                else ReadVideoKeys("No " + label + " key was saved, so nothing was removed.", false);
            });
        }
    }
}
