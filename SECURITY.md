# Security Policy

Metis is currently a research and specification project, not a production runtime or security boundary.

The only executable code in this repository is `prototypes/reference-cpu`. Its parser accepts a small text language and its interpreter enforces one visibility model. That code is not a sandbox, not a privilege boundary, and not a claim that untrusted input is safe to run.

For a defect in that prototype, open a GitHub security advisory if private reporting is enabled. If it is not, contact the repository owner through a verified GitHub profile contact method. Do not publish exploit details in a public issue before that contact.

What an auditor can treat as fact today is written in `docs/legal/AUDIT.md`. That file is not a certification.

No security guarantees are implied.
