# Versions and releases

## Versioning

KeeNext uses [Semantic Versioning](https://semver.org/). While the major version is 0, a minor version may change behaviour or the file handling and a patch version only fixes things. The App Store treats a `-suffix` as a pre-release, so alpha status is stated in the summary and description, not in the version number.

The version lives in `appinfo/info.xml`, `package.json` and `package-lock.json`; `tests/version.spec.ts` fails when they differ from each other or from the newest heading in `CHANGELOG.md`.

Not every commit is a release. Only a tagged commit on `main` is, and the tag `vX.Y.Z` is the one source of what was shipped: the GitHub release, the App Store entry and the signed tarball all point at it. Versions are never reused or moved; a faulty release gets a new patch version.

## Changelog

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), with one deviation: release headings are `## X.Y.Z – YYYY-MM-DD` without brackets, because the App Store reads the changelog of a release from a heading that starts with the version number. The shipped app contains the file.

- User-visible changes go under `## [Unreleased]` in the same pull request that makes them, grouped as Added, Changed, Deprecated, Removed, Fixed or Security.
- Dependency updates go under Changed: libraries the app ships by name, development tools and CI actions in one line. New or changed tests and CI go under a Tests section after the others. Refactoring is left out.
- A change that affects how data is handled, such as key derivation, merge behaviour or what leaves the browser, is always listed, as Security if it closes a hole.

## Cutting a release

1. Move the entries from `## [Unreleased]` under a new `## X.Y.Z – YYYY-MM-DD` heading and raise the version in `appinfo/info.xml`, `package.json` and `package-lock.json` (`npm version X.Y.Z --no-git-tag-version`, then `appinfo/info.xml`). Run `npm test`.
2. Commit as `Release X.Y.Z` and merge to `main`.
3. Start the compose Nextcloud (`docker compose up -d`) and run `make release KEY=… CRT=…`. It writes `build/keenext.tar.gz` and `build/keenext.tar.gz.sig`; see the [README](../README.md#development).
4. Tag the merged commit and push the tag: `git tag -a vX.Y.Z -m "KeeNext X.Y.Z"`, `git push github vX.Y.Z`.
5. Create the GitHub release for the tag with both files from `build/` attached. Its notes are the body of the version's changelog section, without the heading, and relative links in it (`docs/features.md`) made absolute because the release page cannot resolve them:
   `gh release create vX.Y.Z build/keenext.tar.gz build/keenext.tar.gz.sig --title "KeeNext X.Y.Z" --notes-file <notes>`.
6. In the App Store's release form (apps.nextcloud.com/developer/apps/releases/new), enter `https://github.com/keenext/keenext/releases/download/vX.Y.Z/keenext.tar.gz` and the content of the `.sig` file; leave "nightly" unchecked. The App Store downloads the archive, verifies the signature and reads the changelog from it.
7. Point the `[Unreleased]` link at the end of `CHANGELOG.md` to `https://github.com/keenext/keenext/compare/vX.Y.Z...HEAD`.

The very first release also needs the app registered in the App Store (apps.nextcloud.com/developer/apps/new) with the certificate and the signature of the app id: `echo -n keenext | openssl dgst -sha512 -sign <key> | openssl base64`.

## The kdbxweb fork

The fork `@keenext/kdbxweb` has its own Semantic Versioning from 3.0.0 on, independent of KeeNext's version and of upstream, which is no longer maintained; its tags (`vX.Y.Z`) and changelog live in [keenext/kdbxweb](https://github.com/keenext/kdbxweb), see its `FORK.md`. `package.json` pins an exact version, so a new fork release reaches KeeNext as a normal dependency change and, if users can notice it, a changelog entry here.
