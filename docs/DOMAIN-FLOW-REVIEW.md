# Drevanta domains, deployment and email: implementation review

3 December 2026

The goal is a lightweight VPS manager that combines traditional hosting controls with direct application deployment for people who prefer a GUI. This review reads the retained v1.7 code. Findings describe the current prototype; recommendations below are proposed product rules, not newly implemented infrastructure capabilities.

## What is already implemented

| Area | Current source behavior |
| --- | --- |
| Add domain | A short name-only form creates a domain zone, initially in managed DNS mode, with no application destination selected and a default example-VPS address record. Configuration follows in the domain tabs. |
| DNS on Drevanta | Managed zones have nameserver/delegation settings and a record editor for A, AAAA, CNAME, MX, TXT, CAA, NS and SRV. Changes have before/after review. Records and checks are local demonstrations. |
| DNS elsewhere | The external mode retains existing nameservers, shows suggested website records, and directs users to apply them at their DNS provider. The local record editor does not publish to that provider. |
| Website destination | A hostname can select an application, stored files, an HTTP redirect or Configure later. Application domains and the central Domains area use the same model. A redirect is URL forwarding; it is not an external hosting destination. |
| Default application URL | Original application URLs remain available. Users can deploy without first completing custom-domain or email setup. |
| SSL | Per-hostname selection, automatic/custom certificate previews, renewal/HTTPS preferences and certificate activity are present. No certificate authority is contacted. |
| Email | The domain Email tab groups mailboxes, MX/SPF/DKIM/DMARC configuration, aliases and forwarders. These are previews: mailbox provisioning, DNS verification, IMAP/SMTP and dependency enforcement are not connected. |

The sources are `public/unified-v1.7/domain-model.js` (`addZone`, `destination`, `routeStatus`, `addressReady`, `requestSSL`) and `workspace-runtime.js` (`newDomain`, `domainDetail`, `dnsWorkspace`, `nameserverWorkspace`, `mailWorkspace`, the domain form handlers and application creation flow). The eight original scripts remain unchanged by the UI review.

## Recommendation: retain the current short entry flow

Keep **Add domain → domain workspace → configure the required service**. The source already offers Configure later for destinations, default application URLs and the relevant tabs. A new mandatory wizard would duplicate those controls.

Keep the existing Overview, Subdomains, DNS records, Nameservers, Email, SSL & HTTPS and Settings sections. The overview should explain the current DNS provider, the destination of the relevant hostname and the next action for the service the user is setting up. Settings shared by all domains belong in the existing server settings disclosure. Registrar steps should appear when nameserver delegation is required.

## Universal model: DNS management and destinations are independent

A zone's authoritative nameservers determine where its records are managed. Website address records can point to a different host. The website host also needs the hostname configured for its application; DNS records alone are not application routing. See [RFC 1034, zone delegation](https://www.rfc-editor.org/rfc/rfc1034.html) and the [custom-domain setup example](https://vercel.com/docs/domains/set-up-custom-domain).

| DNS managed by | Website served by | Intended Drevanta experience |
| --- | --- | --- |
| Drevanta | A Drevanta application | Select the app; review managed records and delegation; check the hostname and its SSL. |
| Another DNS provider | A Drevanta application | Select the app; show the required records to copy to that provider; check the hostname and its SSL. |
| Drevanta | Shared hosting or another platform | Manage that provider's required records here; treat the website as externally hosted. Its web server and certificate remain with that provider unless a separate integration is explicitly introduced. |
| Another DNS provider | Another host | Retain the domain as optional context for Drevanta services such as mail; clearly identify where website/DNS changes must be made. |

The choice is per hostname: `example.com` can point to shared hosting while `app.example.com` opens a Drevanta application and mail uses a separate provider. A single domain-wide website destination cannot express all of those uses. For external addresses, use provider-specified A/AAAA records or a supported subdomain CNAME; the current editor deliberately disallows an apex CNAME. [DNS record types](https://developers.cloudflare.com/dns/manage-dns-records/reference/dns-record-types/) describes address, alias and mail records.

### Current gap to resolve before claiming full external-host support

The managed record editor accepts external A/AAAA/CNAME targets. However, `addressReady()` recognizes the example VPS addresses, `routeStatus()` expects a local destination, and there is no external-host destination type. A valid DNS-only domain or externally hosted website can consequently appear as Needs DNS or Choose destination. External DNS currently means **DNS managed elsewhere**, not **website hosted elsewhere**.

This requires an explicit future model/status change rather than a cosmetic green badge. The UI review preserves existing model behavior. Before extending it, specify how a DNS-only zone, external website, local application and not-yet-configured hostname should be represented and checked. An intentionally external website must not offer a default repair that replaces its records with the VPS address. This is the material universality gap found in the source.

## Email remains under Email

Keep mail configuration and the services that depend on it together. Website hosting, DNS management and email hosting can each use a different provider. Moving the website must preserve mail and verification records.

For a mail-dependent service, recommend the sequence **configure its mail provider → review the required DNS records → configure the mailbox/sender → enable the dependent service**. Requirements should follow the selected service: receiving mail and sending through an SMTP provider do not have identical prerequisites. Show a compact next action with a link to the existing Email configuration, and return to the service when ready.

An application that does not need email should keep its current direct deployment path. A domain unused for email should not be marked unhealthy solely because optional mail configuration is absent. When DNS is external, Email should show the records to apply at that provider; when Drevanta is authoritative, it can use the same record model and change review. The current Email statuses are illustrative, so production readiness must eventually come from actual service and DNS checks.

## Keeping the product lightweight

- Reuse the existing domain zone, per-hostname destination, DNS record and application models; avoid a second application/domain setup state.
- Keep the short creation forms, default application URLs, existing tabs and contextual next actions. Put optional settings behind disclosures.
- Offer DNS and mail components when their capabilities are enabled; ordinary application deployment should not require every optional hosting service.
- Generate record instructions from one source of truth and preserve unrelated MX/TXT and other service records when changing a website target.
- Keep connection, certificate and mail readiness scoped to the service being checked. A compact dot or padlock still needs an accessible explanation of its actual state.

The implemented presentation changes add no package dependencies and do not introduce another setup wizard or provisioning engine.

## Follow-up acceptance examples

These are proposed criteria for any later model extension, not passing-test claims for unsupported features:

1. Both DNS methods connect the same Drevanta application without changing its deployment flow.
2. A Drevanta-managed zone can intentionally point its apex to shared hosting and a subdomain to a local app without showing the external target as a VPS error.
3. Website changes retain unrelated mail/verification records and do not reset working email configuration.
4. A mail-dependent service offers the missing Email setup action and resumes afterward; an unrelated application can deploy without email.
5. A hostname whose TLS is managed externally is distinguished from a failed local certificate.

The current DOM/source comparison suites protect the retained prototype flows. Native browser rendering, real DNS checks, mail delivery and infrastructure execution are separate verification work.
