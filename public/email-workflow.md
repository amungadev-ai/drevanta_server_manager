# Email workflow and verification boundaries — 0.7.1

Email is optional. The base console, databases and deployments do not require a mail server. The first enabled mailbox starts an owned Docker Mailserver 17.0.0 container containing Postfix, Dovecot and Rspamd. The packaged release pins the image digest tested by CI. It does not install a mail stack on every VPS by default. ClamAV email scanning is not enabled; private-media scanning remains a separate feature.

## Setup in the preserved console

1. Add the domain in **Domains & DNS**, keeping external DNS or choosing Drevanta DNS. Its website can run on Drevanta or another host.
2. Open the domain’s existing **Email** tab and choose **Configure**. Use a dedicated shared hostname such as `mail.example.com`. Its A record must point to the VPS before the first mailbox is created. The console hostname and an application hostname cannot share this mail endpoint. The mail hostname cannot be changed through ordinary settings after configuration; that requires migration.
3. Optionally configure an authenticated SMTP relay using its hostname, port and credentials. Otherwise the server sends directly. Use the relay provider’s SPF instructions; Drevanta does not fabricate its DNS policy.
4. Allow inbound TCP 25 (incoming SMTP), 465 (SMTP over TLS), 587 (submission STARTTLS) and 993 (IMAP over TLS). Ports 80/443 remain necessary for certificates. Your VPS provider controls upstream filtering and reverse DNS. Direct sending requires outbound TCP 25; some providers block it. Docker publishes these selected mail ports when the service starts.
5. Create a mailbox in a project with a password and quota. On an empty server, the form creates the workspace project with the first mailbox; an application is not required. A real server operation obtains and verifies the dedicated mail hostname certificate, starts the service, checks SMTP and IMAP authentication using verified TLS, and generates a real DKIM key. Failed jobs retain existing mail volumes and show their observed error; they do not manufacture a ready state.
6. Choose **Review mail DNS**. For managed DNS, add only reviewed missing records. Existing hosting records, MX and SPF policies are preserved; conflicts require explicit review. For external DNS, copy the proposed records to that provider. The DKIM TXT value appears only after actual key generation.
7. Set PTR at the VPS provider to the shared mail hostname. Run **Check DNS** for MX, mail-host address, SPF record presence, the exact DKIM public key, DMARC record presence and PTR. SPF/DMARC record presence is not full policy evaluation, and matching records do not prove deliverability or reputation.

Each mailbox retains **Open Mail** in its row; the old side pane remains removed. The native Mail shell opens in a separate protected tab using the administrator’s same-origin session. It supports Inbox/folders, search, compose, attachments, text reading, read/star flags, move to Archive/Spam/Trash, and saving drafts. Email HTML is converted to plain text on the server; scripts, remote images and tracking are not rendered. SMTP/IMAP credentials never go into the URL or browser storage. A remote preview session cannot transfer its in-memory bearer token into a new tab: sign in at the VPS console first.

The web client currently lists the latest 50 matching messages per folder, supports ASCII IMAP TEXT search, limits text to 1 MiB, attachments to ten/10 MiB combined, and encoded message reading to 20 MiB. Unicode content and folder names remain supported. Rich HTML editing, a contacts/address-book service, complete pagination, resuming/editing existing drafts, permanent mailbox/message purging, customer-level webmail accounts and mail migration tools are not implemented. Individual mailbox credentials work with external IMAP/SMTP clients; the Drevanta web interface currently requires the server administrator session.

## Applications and agents

In **Manage mailbox → Connect application**, select an application in the same project. The default protected binding supplies:

| Variable | Meaning |
| --- | --- |
| `SMTP_HOST` | Shared mail hostname, also a private Docker network alias |
| `SMTP_PORT` | `465` |
| `SMTP_SECURE` | `true` |
| `SMTP_USER` | Mailbox address |
| `SMTP_PASSWORD` | Decrypted only for the runtime environment |
| `SMTP_CONFIG` | JSON `{host,port,secure,auth:{user,pass}}` for compatible clients |

Redeploy after creating the binding or changing its password. An application must actually read these variables and call an SMTP client; Drevanta does not inject email logic into application code. The private hostname keeps certificate-name verification valid without exposing a password through API metadata. Use TLS verification in the application.

GitHub, ZIP, File Manager, CLI and agent-token deployments use the same binding resolver. A bound mailbox that is pending, disabled or out of sync blocks new deployment credentials. Unbound applications are unaffected. Mailbox management requires owner authority; project-scoped deployment tokens can deploy an already configured application without reading mailbox administration credentials through the API.

Password changes restart the owned mail container, ending current sessions and invalidating the old login. Applications retain their old environment until redeployed. Disabling a mailbox removes its login from the generated account configuration but retains mail volumes. With no enabled mailboxes, the service stops. Ordinary reconfiguration never deletes mail data. Domains with retained mailboxes cannot be silently deleted. Permanent mail deletion and hostname migration require a separately reviewed workflow.

## Submission and maintenance

SMTP sends and drafts are queued with idempotency keys. Message text, queued attachments, relay secrets and mailbox passwords use the existing encrypted store. A repeated identical key returns the original operation. Accepted SMTP messages return `submitted` (or `submitted_with_refusals` for partial recipient acceptance), with `deliveryVerified:false`. Local receipt, external acceptance, spam placement and inbox delivery are separate facts. A missing SMTP acknowledgement is `recovery_required`; inspect the queue/recipient before attempting another send, to avoid duplicates. A Sent-copy failure does not falsely report that an accepted message was not submitted.

The existing hourly certificate renewal also renews the owned mail certificate and restarts only the running, labelled mail container when the certificate changes. Fresh setup privately archives the mail configuration/metadata and owned Nginx route, stops/renames its owned container and isolates new mail volumes. Normal upgrades preserve the existing account, configuration and volumes. Updating settings briefly interrupts mail sessions. Off-server mail backup and restoration drills remain necessary.

## Evidence

`check:mail-host` runs on disposable Linux CI using reserved `.test` accounts and a fixture CA. It checks real Docker Mailserver accounts, verified TLS, wrong-password and wrong-hostname rejection, quotas, DKIM public-key generation, running Rspamd/config validation, actual local SMTP→IMAP receipt, MIME/attachments, read/star/search/folder moves/drafts, aliases, open-relay rejection, and a deployed application using its real protected SMTP binding. It also checks rotation, application redeployment, disabled-account rejection and retained messages after re-enabling. It sends no external message.

`check:mail-ui` checks the original Email components and generated native Mail shell against the actual API with an explicitly mocked transport. Backend and Python tests cover permissions, idempotency, encryption, domain preservation, DNS conflicts, MIME validation, safe text reading, certificate ownership/rollback and renewal selection. These are distinct from public deliverability tests.

Not established by these tests: the target VPS installation, its public mail hostname/ACME issuance, provider ports/PTR, a live external SMTP relay, outbound receipt/spam placement, public inbound mail, actual GitHub App pushes, or pixel-perfect browser comparison. Do not label these verified until separate live acceptance succeeds.
