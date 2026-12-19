# GitHub and search discoverability

## P0 — Make the repository easy to find and evaluate

- Set the GitHub About description to “Mount Telegram as a desktop drive. Browse private Telegram files from Windows Explorer, with experimental macOS and Linux support.”
- Add focused topics such as `telegram`, `telegram-storage`, `virtual-drive`, `rclone`, `webdav`, `winfsp`, `electron`, and `appimage`.
- Keep the one-sentence explanation and download links near the top of the README. Use phrases readers may search for where they describe real features, such as “mount Telegram as a drive,” “Telegram drive for Windows,” “Telegram app key,” and “Linux AppImage.” Avoid repeating the same terms in unrelated sections. [Google Search Essentials](https://developers.google.com/search/docs/essentials)
- Capture a real Windows Explorer mount, transfer status and the update banner using disposable demo files. Crop out phone numbers, QR codes, session details and private names. Add descriptive alt text and a small image near Downloads. Record a 30–60 second demo of mount, copy and confirmation after the workflow works on a test account.

## P1 — Launch with a release people can evaluate

- Update `RELEASE_NOTES.md` before each release-worthy push. Lead with changes users can see and mention migrations, platform limits or recovery steps where they apply. CI uses the same file for GitHub and the offline dialog.
- After a Windows smoke test, announce the release in relevant Telegram, Windows utilities, rclone or self-hosting communities that permit project posts. Use the repository link and the demo. List macOS and Linux as experimental and ask volunteers for their OS, architecture, installation path and results. Consider a Show HN or an open-source newsletter when installation and recovery are reproducible.
- Keep the repo as the first destination so users see prerequisites before downloading an asset. If organic search becomes an acquisition channel, add a small project site with stable install and troubleshooting links and verify that site in Search Console. [Google SEO Starter Guide](https://developers.google.com/search/docs/fundamentals/seo-starter-guide)

## P2 — Measure and iterate

- Before announcing, record weekly unique repository visitors, top referrers and downloads by platform. Export GitHub Insights → Traffic or query `gh api repos/sarthakkaushik927/Tele2Drive/traffic/popular/referrers` with repository access. The traffic window is 14 days, so keep a weekly snapshot. [GitHub repository traffic](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-traffic-to-a-repository)
- Snapshot `gh api repos/sarthakkaushik927/Tele2Drive/releases/latest --jq '{tag: .tag_name, assets: [.assets[] | {name, download_count}]}'` daily during launch and before publishing a replacement. Each new release starts new counters and old releases are pruned. Counts include in-app downloads and retries. [GitHub release asset API](https://docs.github.com/en/rest/releases/assets)
- Log the date and destination of each announcement. Compare referrer and download changes over the following week against the prelaunch baseline. GitHub cannot attribute each asset download to a specific referral. If a project site is introduced, use campaign links and aggregate outbound click counts there, and consult Search Console for search impressions and clicks. Review after two weeks to decide which docs or channels to improve.
