# Muse connector reviewer packet

Source pack for a Collabute directory listing on [Muse Connector Platform](https://muse.ai/platform). Meta has no public SDK. They review a product description, then run functional, security, and legal checks plus end-to-end testing.

Collabute already exposes the connector surface: Streamable HTTP MCP at `https://api.collabute.ai/api/mcp` with OAuth 2.1 + PKCE.

| Doc | Use |
| --- | --- |
| [pitch.md](./pitch.md) | Form answer: everyday jobs + golden utterances |
| [mcp-one-pager.md](./mcp-one-pager.md) | Public reviewer link: URL, OAuth, scopes, errors |
| [legal.md](./legal.md) | Privacy, terms, third-party data, consent |
| [security.md](./security.md) | Security questionnaire answers |
| [reviewer-tenant.md](./reviewer-tenant.md) | Meta e2e tenant + seed script |
| [directory-assets.md](./directory-assets.md) | Name, copy, logo, support |
| [submit.md](./submit.md) | Form field answers + submit status |

Public links to attach on the form:

- Product: https://collabute.ai
- MCP: https://api.collabute.ai/api/mcp
- Developer docs: https://docs.collabute.ai/developers
- MCP client setup: https://docs.collabute.ai/integrations/coding-tools
- OpenAPI: https://collabute.ai/openapi.json
- Privacy: https://collabute.ai/privacy-policy
- Terms: https://collabute.ai/terms-and-conditions
- Support: https://collabute.ai/support
- Contact: team@collabute.com

Stripe Link is not part of this submission. Collabute billing stays on existing Stripe Checkout. Add Link only if Meta requires in-agent purchase later.
