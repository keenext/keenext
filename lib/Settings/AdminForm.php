<?php

declare(strict_types=1);

namespace OCA\KeeNext\Settings;

use OCA\KeeNext\Service\AdminSettingsService;
use OCP\IL10N;
use OCP\IUser;
use OCP\Settings\DeclarativeSettingsTypes;
use OCP\Settings\IDeclarativeSettingsFormWithHandlers;

/**
 * The admin's switches in Administration → Security. Nextcloud renders the form
 * and allows only admins to change it.
 */
final class AdminForm implements IDeclarativeSettingsFormWithHandlers {
	public function __construct(
		private IL10N $l,
		private AdminSettingsService $settings,
	) {
	}

	#[\Override]
	public function getSchema(): array {
		return [
			'id' => 'keenext-admin',
			'priority' => 50,
			'section_type' => DeclarativeSettingsTypes::SECTION_TYPE_ADMIN,
			'section_id' => 'security',
			'storage_type' => DeclarativeSettingsTypes::STORAGE_TYPE_EXTERNAL,
			'title' => 'KeeNext',
			'description' => $this->l->t('Databases are decrypted in the browser; these settings decide what else KeeNext may do.'),
			'doc_url' => 'https://github.com/keenext/keenext/blob/main/docs/sharing.md',
			'fields' => [
				[
					'id' => AdminSettingsService::EXTERNAL_REQUESTS,
					'title' => $this->l->t('Requests to other servers'),
					'description' => $this->l->t('The breach check sends the first 5 characters of each password\'s SHA-1 hash from the browser to api.pwnedpasswords.com. Downloading a favicon makes this server request the icon from the entry\'s website. Both only happen when a user starts them.'),
					'type' => DeclarativeSettingsTypes::CHECKBOX,
					'label' => $this->l->t('Allow the breach check and favicon downloads'),
					'default' => true,
				],
				[
					'id' => AdminSettingsService::NEXTCLOUD_KEY_FILES,
					'title' => $this->l->t('Key files stored in Nextcloud'),
					'description' => $this->l->t('A key file stored in Nextcloud can be read by this server and by everyone the folder is shared with. When this is off, key files can only be chosen from the user\'s device, and remembered key files from Nextcloud are no longer used.'),
					'type' => DeclarativeSettingsTypes::CHECKBOX,
					'label' => $this->l->t('Allow key files stored in Nextcloud'),
					'default' => true,
				],
			],
		];
	}

	#[\Override]
	public function getValue(string $fieldId, IUser $user): mixed {
		return $this->settings->allows($fieldId);
	}

	#[\Override]
	public function setValue(string $fieldId, mixed $value, IUser $user): void {
		$this->settings->set($fieldId, filter_var($value, FILTER_VALIDATE_BOOLEAN));
	}
}
