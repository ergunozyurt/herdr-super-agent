export const FEEDBACK_URL = "https://github.com/ergunozyurt/herdr-super-agent/issues/new/choose";

// Herdr broadcasts commands to every shown panel. Share one confirmation until
// the dialog closes (including Esc), not a timer or a flag on a single panel.
export class FeedbackDialog {
  overlay = null;

  show(mod, openOverlay) {
    if (this.overlay !== null) return;
    this.overlay = openOverlay({ mod, kind: "dialog", width: 530, height: 198, props: { feedback: true } });
    this.submitted = false;
  }

  closed(id) {
    if (id === this.overlay) this.overlay = null;
  }

  async confirm(id, cx, platform, exec) {
    if (this.overlay === null || id !== this.overlay || this.submitted) return;
    this.submitted = true;
    try {
      if (typeof cx.open_url === "function") {
        cx.open_url(FEEDBACK_URL);
        return true;
      }
      // Older hosts without the native action: local argv only, never a shell.
      const opener = platform === "macos" ? "open" : platform === "linux" ? "xdg-open" : null;
      if (!opener) return false;
      return (await exec(opener, [FEEDBACK_URL])).code === 0;
    } catch {
      // Never retry a failed handoff: the browser may already have opened.
      return false;
    }
  }
}
