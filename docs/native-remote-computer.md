# Native remote computer

The desktop app can pair with another Flapstack host on a private network, show
work selected by that host, and answer its agent clarification requests. Open
**Settings → Workspace & Extensions → Mobile Companion** on the connecting
desktop. Keep Flapstack running on the host and both computers connected to the
same private network or VPN.

1. On the host, enable the private HTTPS bridge and create a pairing offer.
   Copy its connection link to the other computer before the offer expires.
2. On the connecting desktop, paste the link and enter a computer label. Compare
   its address and certificate fingerprint with the host before pairing.
3. On the host, choose the paired device and the workspaces it can access.
   **Allow workspace chats** lets it read, start and continue chats in those
   workspaces. Choose **Chats and controls** if it also needs to manage runs or
   respond to approval requests. On the connecting desktop, select **Refresh
   access** when it is waiting, choose the available projects if prompted, and
   select **Connect**. If an older host cannot list access, copy the grant ID
   from that host and expand **Use a grant ID from an older host**.
4. Wait for current host state. Review the exact host, chat and request before
   confirming and sending an answer. A pending delivery is not a completed
   answer; wait for the host receipt.

The signing identity is stored through OS protected storage. Pairing fails if
protected storage is unavailable; there is no plaintext fallback. Certificate
pinning belongs only to this connection and does not change OS trust. Only
explicit private-network HTTPS addresses are accepted, and redirects are rejected.

Disconnect stops the local connection and pauses automatic reconnect for this
app session. Connect again or select a different computer to resume. A connection
drop, session expiry, or request for a new snapshot triggers a limited series of
reconnect attempts using the saved grant. Each attempt authenticates again and
requires a fresh scoped snapshot. Flapstack hides remote work while access is
unverified and stops retrying if the host rejects access or the certificate
changes. If the connection ends before you get a receipt, check the conversation
before sending again. Reconnect never replays a message. Revoke the device or its
grant on the host to remove its access.

Paired projects appear in the sidebar under their computer. Select a project to
start a chat or select one of its chats to continue. The header shows the
connection state. Use **Retry** if the computer is offline. View-only grants
permit reading. Manage pairing and workspace access under **Settings →
Mobile companion**.

Open **Side question** to ask about the selected
conversation on the host. The answer stays in the side conversation.
Workspace chat access is required to ask, stop, or retry a question.

**Run activity** shows the selected run’s public tool steps in order. Use
**Earlier steps** and **Later steps** to browse a longer run. Each step shows
its tool label and outcome. Workspace chat access is enough to view activity.
**Run controls** shows the actions available for the current run and grant.
Pause and Resume control Flapstack's delivery of activity while the provider
may continue working.

On the host, open the running chat and choose **More chat actions → Approve
remote cancel**. Select the paired device and choose **Create one-time token**.
Enter the token in **Run controls → Cancel run** for the same chat on that
device. The code authorizes one attempt for that device and run version within
two minutes. Wait for the host receipt to confirm cancellation. If confirmation
is missing, the outcome remains unknown until you check the host.

Pairing fields remain fixed while the request is pending. A rejected request
keeps the link and label so you can correct them; successful pairing clears the
old host's grant field. Expired links require a fresh offer from the host.

A local answer submission error preserves the answer for correction and retry.
Once submitted, the current request stays locked while waiting for its host
receipt. Submission does not mean completion. A failed or unknown receipt must
be checked on the host; this client does not offer automatic replay or a forced
retry of an already submitted request. A new request version can be answered.
