# Native remote computer

The desktop app can pair with another Flapstack host on a private network, show
work selected by that host, and answer its agent clarification requests. Open
Settings → Mobile companion → Remote computer on the connecting desktop.

1. On the host, enable the private HTTPS bridge and create a pairing offer.
   Copy its connection link to the other computer before the offer expires.
2. On the connecting desktop, paste the link and enter a computer label. Compare
   its address and certificate fingerprint with the host before pairing.
3. On the host, choose the paired device and the workspaces it can access.
   **Allow workspace chats** lets it read, start and continue chats in those
   workspaces. Choose **Chats and controls** if it also needs to manage runs or
   respond to approval requests. Copy the grant ID into the connecting desktop
   and select **Connect**.
4. Wait for current host state. Review the exact host, chat and request before
   confirming and sending an answer. A pending delivery is not a completed
   answer; wait for the host receipt.

The signing identity is stored through OS protected storage. Pairing fails if
protected storage is unavailable; there is no plaintext fallback. Certificate
pinning belongs only to this connection and does not change OS trust. Only
explicit private-network HTTPS addresses are accepted, and redirects are rejected.

Disconnect stops the local connection. Reconnect authenticates again and requires
a fresh scoped snapshot. Expired state or revoked access disables answers. If a
connection ends without a receipt, check the host before resubmitting: the client
does not replay uncertain commands. Revoke the device or its grant on the host
to remove its access.

Open Remote workspaces from the project picker, or use the remote computer section in Settings. Pair additional hosts using Pair another computer. Use the Computer selector to switch hosts, then connect with a grant from the selected host. After connecting, choose a granted project under Workspace on the remote computer.
Choose New chat and an agent, or open an existing chat and conversation. Send to
the named host starts work in its workspace. Results appear in the host
transcript. A view-only grant permits reading. Chat creation and follow-ups use
the same host capabilities and command receipts as the phone client. An uncertain
delivery requires checking the host conversation before sending again.

Pairing fields remain fixed while the request is pending. A rejected request
keeps the link and label so you can correct them; successful pairing clears the
old host's grant field. Expired links require a fresh offer from the host.

A local answer submission error preserves the answer for correction and retry.
Once submitted, the current request stays locked while waiting for its host
receipt. Submission does not mean completion. A failed or unknown receipt must
be checked on the host; this client does not offer automatic replay or a forced
retry of an already submitted request. A new request version can be answered.
