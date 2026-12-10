<?php

declare(strict_types=1);

namespace OCA\KeeNext\Controller;

use OCA\KeeNext\AppInfo\Application;
use OCA\KeeNext\Service\AdminSettingsService;
use OCA\KeeNext\Service\FaviconService;
use OCA\KeeNext\Service\FileResolver;
use OCA\KeeNext\Service\RecentFilesService;
use OCA\KeeNext\Service\SettingsService;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\ApiRoute;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\UserRateLimit;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\OCS\OCSBadRequestException;
use OCP\AppFramework\OCS\OCSForbiddenException;
use OCP\AppFramework\OCS\OCSNotFoundException;
use OCP\AppFramework\OCSController;
use OCP\Files\NotFoundException;
use OCP\IRequest;
use OCP\IUserSession;

/**
 * Metadata only. Database contents never pass through here; the client reads
 * and writes the encrypted files over WebDAV. The favicon lookup is the one
 * route that contacts another server, and it only sees the address the user
 * asked about; the admin can turn it off.
 */
final class ApiController extends OCSController {
	public function __construct(
		IRequest $request,
		private IUserSession $userSession,
		private FileResolver $fileResolver,
		private RecentFilesService $recentFiles,
		private SettingsService $settings,
		private FaviconService $favicons,
		private AdminSettingsService $adminSettings,
	) {
		parent::__construct(Application::APP_ID, $request);
	}

	private function userId(): string {
		$user = $this->userSession->getUser();
		if ($user === null) {
			throw new \RuntimeException('NoAdminRequired routes always have a user');
		}
		return $user->getUID();
	}

	/**
	 * Current path and state of a file, for opening by id.
	 */
	#[NoAdminRequired]
	#[ApiRoute(verb: 'GET', url: '/api/v1/files/{fileId}', requirements: ['fileId' => '\d+'])]
	public function file(int $fileId): DataResponse {
		try {
			return new DataResponse($this->fileResolver->describe($this->userId(), $fileId));
		} catch (NotFoundException) {
			throw new OCSNotFoundException('File not found');
		}
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'GET', url: '/api/v1/recent')]
	public function recent(): DataResponse {
		return $this->recentList();
	}

	/**
	 * @param int $fileId database that was opened
	 * @param ?int $keyFileId key file used for it, if it should be remembered
	 */
	#[NoAdminRequired]
	#[ApiRoute(verb: 'POST', url: '/api/v1/recent')]
	public function touchRecent(int $fileId, ?int $keyFileId = null): DataResponse {
		if (!$this->adminSettings->allows(AdminSettingsService::NEXTCLOUD_KEY_FILES)) {
			$keyFileId = null;
		}
		try {
			$this->recentFiles->touch($this->userId(), $fileId, $keyFileId);
		} catch (NotFoundException) {
			throw new OCSNotFoundException('File not found');
		}
		return $this->recentList();
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'DELETE', url: '/api/v1/recent/{fileId}', requirements: ['fileId' => '\d+'])]
	public function removeRecent(int $fileId): DataResponse {
		$this->recentFiles->remove($this->userId(), $fileId);
		return $this->recentList();
	}

	/**
	 * Key files are left out while the admin does not allow key files from Nextcloud;
	 * `touchRecent` then forgets the one of each database opened.
	 */
	private function recentList(): DataResponse {
		$files = $this->recentFiles->list($this->userId());
		if (!$this->adminSettings->allows(AdminSettingsService::NEXTCLOUD_KEY_FILES)) {
			$files = array_map(static fn (array $file): array => ['keyFile' => null] + $file, $files);
		}
		return new DataResponse($files);
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'DELETE', url: '/api/v1/recent')]
	public function clearRecent(): DataResponse {
		$this->recentFiles->clear($this->userId());
		return new DataResponse([], Http::STATUS_OK);
	}

	#[NoAdminRequired]
	#[ApiRoute(verb: 'GET', url: '/api/v1/settings')]
	public function getSettings(): DataResponse {
		return new DataResponse($this->settings->get($this->userId()));
	}

	/**
	 * @param array<string, mixed> $settings subset of settings to change
	 */
	#[NoAdminRequired]
	#[ApiRoute(verb: 'PUT', url: '/api/v1/settings')]
	public function updateSettings(array $settings): DataResponse {
		return new DataResponse($this->settings->update($this->userId(), $settings));
	}

	/**
	 * Icon of the website at $url, as base64 data.
	 *
	 * @param string $url address stored in an entry
	 */
	#[NoAdminRequired]
	#[UserRateLimit(limit: 60, period: 60)]
	#[ApiRoute(verb: 'GET', url: '/api/v1/favicon')]
	public function favicon(string $url): DataResponse {
		if (!$this->adminSettings->allows(AdminSettingsService::EXTERNAL_REQUESTS)) {
			throw new OCSForbiddenException('Requests to other servers are turned off');
		}
		try {
			$icon = $this->favicons->find($url);
		} catch (\InvalidArgumentException) {
			throw new OCSBadRequestException('Not an http(s) address');
		}
		if ($icon === null) {
			throw new OCSNotFoundException('No icon found');
		}
		return new DataResponse($icon);
	}
}
