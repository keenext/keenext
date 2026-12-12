<?php

declare(strict_types=1);

namespace OCA\KeeNext\Tests\Service;

use OCA\KeeNext\Service\AdminSettingsService;
use OCA\KeeNext\Settings\AdminForm;
use OCP\IAppConfig;
use OCP\IL10N;
use OCP\IUser;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\TestCase;

class AdminSettingsServiceTest extends TestCase {
	/** @var array<string, bool> */
	private array $stored = [];
	private AdminSettingsService $service;

	protected function setUp(): void {
		/** @var IAppConfig&MockObject $appConfig */
		$appConfig = $this->createMock(IAppConfig::class);
		$appConfig->method('getValueBool')->willReturnCallback(
			fn (string $app, string $key, bool $default) => $this->stored[$key] ?? $default,
		);
		$appConfig->method('setValueBool')->willReturnCallback(function (string $app, string $key, bool $value): bool {
			$this->stored[$key] = $value;
			return true;
		});
		$this->service = new AdminSettingsService($appConfig);
	}

	public function testEverythingIsAllowedByDefault(): void {
		$this->assertSame([
			AdminSettingsService::EXTERNAL_REQUESTS => true,
			AdminSettingsService::NEXTCLOUD_KEY_FILES => true,
		], $this->service->all());
	}

	public function testRefusesUnknownKeys(): void {
		$this->expectException(\InvalidArgumentException::class);
		$this->service->set('somethingElse', false);
	}

	public function testFormReadsAndWritesThroughTheService(): void {
		$l = $this->createMock(IL10N::class);
		$l->method('t')->willReturnArgument(0);
		$form = new AdminForm($l, $this->service);
		$user = $this->createMock(IUser::class);

		$ids = array_column($form->getSchema()['fields'], 'id');
		$this->assertSame(AdminSettingsService::KEYS, $ids);

		// The settings page sends checkbox values as booleans or as strings.
		$form->setValue(AdminSettingsService::NEXTCLOUD_KEY_FILES, 'false', $user);
		$form->setValue(AdminSettingsService::EXTERNAL_REQUESTS, false, $user);
		$this->assertFalse($form->getValue(AdminSettingsService::NEXTCLOUD_KEY_FILES, $user));
		$this->assertFalse($this->service->allows(AdminSettingsService::EXTERNAL_REQUESTS));

		$form->setValue(AdminSettingsService::EXTERNAL_REQUESTS, '1', $user);
		$this->assertTrue($this->service->allows(AdminSettingsService::EXTERNAL_REQUESTS));
	}
}
