-- Publish the current recording/privacy disclosure for trusted capture
-- surfaces. The immutable hash is SHA-256 of the bundled May 2026
-- Collabute_Privacy_Policy.md document served at the URL below.
INSERT INTO "meeting_capture_disclosures" (
	"id",
	"surface",
	"version",
	"sha256",
	"document_url",
	"published_at",
	"expires_at",
	"revoked_at",
	"created_at",
	"updated_at"
)
VALUES
	(
		'capture_disclosure_web_privacy_2026_05',
		'WEB',
		'privacy-2026-05',
		'aedd4426087bc626312fc0c04ff9a7cfc861588e0c63cb23b8572b8f78ca1664',
		'https://collabute.ai/privacy-policy',
		'2026-05-01T00:00:00.000Z',
		NULL,
		NULL,
		NOW(),
		NOW()
	),
	(
		'capture_disclosure_desktop_privacy_2026_05',
		'DESKTOP',
		'privacy-2026-05',
		'aedd4426087bc626312fc0c04ff9a7cfc861588e0c63cb23b8572b8f78ca1664',
		'https://collabute.ai/privacy-policy',
		'2026-05-01T00:00:00.000Z',
		NULL,
		NULL,
		NOW(),
		NOW()
	)
ON CONFLICT ("surface", "version") DO NOTHING;
