<?php

declare(strict_types=1);

namespace OCA\KeeNext\Service;

use OCA\KeeNext\AppInfo\Application;
use OCP\IAppConfig;

/**
 * Instance-wide rules set by the admin. Both default to allowed, so installing
 * an update changes nothing for existing users.
 */
final class AdminSettingsService {
	/** Breach check (browser → api.pwnedpasswords.com) and favicon download (server → website). */
	public const EXTERNAL_REQUESTS = 'externalRequests';
	/** Key files the client loads from Nextcloud and remembers by file id. */
	public const NEXTCLOUD_KEY_FILES = 'nextcloudKeyFiles';

	public const KEYS = [self::EXTERNAL_REQUESTS, self::NEXTCLOUD_KEY_FILES];

	public function __construct(
		private IAppConfig $appConfig,
	) {
	}

	public function allows(string $key): bool {
		self::assertKnown($key);
		return $this->appConfig->getValueBool(Application::APP_ID, $key, true);
	}

	public function set(string $key, bool $allowed): void {
		self::assertKnown($key);
		$this->appConfig->setValueBool(Application::APP_ID, $key, $allowed);
	}

	/**
	 * @return array<string, bool>
	 */
	public function all(): array {
		$settings = [];
		foreach (self::KEYS as $key) {
			$settings[$key] = $this->allows($key);
		}
		return $settings;
	}

	private static function assertKnown(string $key): void {
		if (!in_array($key, self::KEYS, true)) {
			throw new \InvalidArgumentException('Unknown admin setting ' . $key);
		}
	}
}
