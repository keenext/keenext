<?php

declare(strict_types=1);

namespace OCA\KeeNext\Tests\Service;

use OCA\KeeNext\Service\FaviconService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\Http\Client\IClient;
use OCP\Http\Client\IClientService;
use OCP\Http\Client\IResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class FaviconServiceTest extends TestCase {
	private const PNG = "\x89PNG\r\n\x1a\n" . 'pixels';

	/** @var list<string> */
	private array $requested = [];

	/** @var list<array<string, mixed>> options of each request, in order */
	private array $options = [];

	/** Seconds on the clock the service sees; tests move it. */
	private float $clock = 1_700_000_000.0;

	/**
	 * @param array<string, string|int|resource|array{int, string}> $responses body by URL (a stream to control how
	 *                                                                         it arrives), a status code for a failed
	 *                                                                         response, or [status, Location] for a redirect
	 * @param float $secondsPerRequest how far the clock moves while a request is answered
	 */
	private function service(array $responses, float $secondsPerRequest = 0.0): FaviconService {
		$client = $this->createMock(IClient::class);
		$client->method('get')->willReturnCallback(function (string $url, array $options) use ($responses, $secondsPerRequest): IResponse {
			$this->requested[] = $url;
			$this->options[] = $options;
			$this->clock += $secondsPerRequest;
			$answer = $responses[$url] ?? 404;
			if ($answer === 'throw') {
				throw new \RuntimeException('connection refused');
			}
			$response = $this->createMock(IResponse::class);
			if (is_array($answer)) {
				[$status, $location] = $answer;
				$response->method('getStatusCode')->willReturn($status);
				$response->method('getHeader')->willReturnCallback(fn (string $name): string => strtolower($name) === 'location' ? $location : '');
				$answer = '';
			} else {
				$response->method('getStatusCode')->willReturn(is_int($answer) ? $answer : 200);
				$response->method('getHeader')->willReturn('');
			}
			if (is_resource($answer)) {
				$stream = $answer;
			} else {
				$stream = fopen('php://memory', 'r+');
				fwrite($stream, is_int($answer) ? '' : $answer);
				rewind($stream);
			}
			$response->method('getBody')->willReturn($stream);
			return $response;
		});
		$clients = $this->createMock(IClientService::class);
		$clients->method('newClient')->willReturn($client);
		$time = $this->createMock(ITimeFactory::class);
		$time->method('now')->willReturnCallback(
			fn (): \DateTimeImmutable => \DateTimeImmutable::createFromFormat('U.u', sprintf('%.6F', $this->clock)),
		);
		return new FaviconService($clients, $time);
	}

	/**
	 * A body that arrives one byte per read, each taking $secondsPerByte on the test's clock:
	 * a server that never trips a per-read timeout.
	 *
	 * @return resource
	 */
	private function trickle(string $body, float $secondsPerByte) {
		if (!in_array('trickle', stream_get_wrappers(), true)) {
			stream_wrapper_register('trickle', TrickleStream::class);
		}
		TrickleStream::$body = $body;
		TrickleStream::$reads = 0;
		TrickleStream::$onRead = function () use ($secondsPerByte): void {
			$this->clock += $secondsPerByte;
		};
		return fopen('trickle://body', 'r');
	}

	public function testUsesTheIconTheSiteAnnounces(): void {
		$service = $this->service([
			'https://example.org/login' => '<html><head><link rel="shortcut icon" href="/static/icon.png"></head></html>',
			'https://example.org/static/icon.png' => self::PNG,
		]);

		$icon = $service->find('https://example.org/login');

		$this->assertSame('image/png', $icon['mime'] ?? null);
		$this->assertSame(self::PNG, base64_decode($icon['data'] ?? ''));
	}

	public function testPrefersRegularIconsOverTouchIcons(): void {
		$service = $this->service([
			'https://example.org/' => '<link rel="apple-touch-icon" href="touch.png"><link rel="icon" href="small.png">',
			'https://example.org/touch.png' => self::PNG . 'touch',
			'https://example.org/small.png' => self::PNG . 'small',
		]);

		$icon = $service->find('https://example.org/');

		$this->assertSame(self::PNG . 'small', base64_decode($icon['data'] ?? ''));
	}

	public function testFallsBackToFaviconIco(): void {
		$service = $this->service([
			'https://example.org/app/' => '<html></html>',
			'https://example.org/favicon.ico' => "\x00\x00\x01\x00icon",
		]);

		$icon = $service->find('https://example.org/app/');

		$this->assertSame('image/x-icon', $icon['mime'] ?? null);
	}

	public function testSkipsAnswersThatAreNotImages(): void {
		$service = $this->service([
			'https://example.org/' => '<link rel="icon" href="/broken.png">',
			'https://example.org/broken.png' => '<html>Not found</html>',
			'https://example.org/favicon.ico' => self::PNG,
		]);

		$icon = $service->find('https://example.org/');

		$this->assertSame('image/png', $icon['mime'] ?? null);
		$this->assertContains('https://example.org/broken.png', $this->requested);
	}

	public function testFindsNothingWhenTheSiteIsDownOrHasNoIcon(): void {
		$this->assertNull($this->service(['https://down.example/' => 'throw'])->find('https://down.example/'));
		$this->assertNull($this->service(['https://example.org/' => '<html></html>'])->find('https://example.org/'));
	}

	public function testRejectsIconsAboveTheSizeLimit(): void {
		$service = $this->service([
			'https://example.org/' => '<link rel="icon" href="/big.png">',
			'https://example.org/big.png' => self::PNG . str_repeat('x', FaviconService::MAX_ICON_BYTES),
		]);

		$this->assertNull($service->find('https://example.org/'));
	}

	public function testStopsAskingOnceTheTimeBudgetIsUsedUp(): void {
		$service = $this->service([
			'https://example.org/' => '<link rel="icon" href="/a.png"><link rel="icon" href="/b.png"><link rel="icon" href="/c.png">',
			'https://example.org/a.png' => '<html>Not an image</html>',
			'https://example.org/b.png' => '<html>Not an image</html>',
			'https://example.org/c.png' => self::PNG,
		], secondsPerRequest: FaviconService::TIME_BUDGET / 2 + 1);

		$this->assertNull($service->find('https://example.org/'));
		$this->assertSame(['https://example.org/', 'https://example.org/a.png'], $this->requested);
	}

	public function testGivesUpOnAnAnswerThatTricklesIn(): void {
		$service = $this->service([
			'https://example.org/' => $this->trickle('<html>' . str_repeat(' ', 100_000) . '</html>', 1.0),
			'https://example.org/favicon.ico' => self::PNG,
		]);

		$this->assertNull($service->find('https://example.org/'));
		$this->assertLessThanOrEqual(FaviconService::TIME_BUDGET + 1, TrickleStream::$reads);
		$this->assertSame(['https://example.org/'], $this->requested);
	}

	public function testReadsAnAnswerThatArrivesInPieces(): void {
		$service = $this->service([
			'https://example.org/' => '<html></html>',
			'https://example.org/favicon.ico' => $this->trickle(self::PNG, 0.1),
		]);

		$icon = $service->find('https://example.org/');

		$this->assertSame(self::PNG, base64_decode($icon['data'] ?? ''));
	}

	public function testFollowsRedirectsWithARequestPerAddress(): void {
		$service = $this->service([
			'https://example.org/' => [301, 'https://www.example.org/'],
			'https://www.example.org/' => [302, '/home'],
			'https://www.example.org/home' => '<link rel="icon" href="/icon.png">',
			'https://example.org/icon.png' => [307, 'https://cdn.example/icon.png'],
			'https://cdn.example/icon.png' => self::PNG,
		]);

		$icon = $service->find('https://example.org/');

		$this->assertSame(self::PNG, base64_decode($icon['data'] ?? ''));
		$this->assertSame([
			'https://example.org/',
			'https://www.example.org/',
			'https://www.example.org/home',
			'https://example.org/icon.png',
			'https://cdn.example/icon.png',
		], $this->requested);
		// Nextcloud's client then checks every address itself; its own redirect handling would not pin DNS.
		foreach ($this->options as $options) {
			$this->assertFalse($options['allow_redirects']);
		}
	}

	public function testStopsAtARedirectTheClientRefuses(): void {
		// The client throws LocalServerException for a local target; any exception ends the lookup.
		$service = $this->service([
			'https://example.org/' => [302, 'http://169.254.169.254/latest/meta-data/'],
			'http://169.254.169.254/latest/meta-data/' => 'throw',
		]);

		$this->assertNull($service->find('https://example.org/'));
		$this->assertSame(['https://example.org/', 'http://169.254.169.254/latest/meta-data/', 'https://example.org/favicon.ico'], $this->requested);
	}

	public function testDoesNotFollowRedirectsToOtherSchemes(): void {
		$service = $this->service([
			'https://example.org/' => [302, 'file:///etc/passwd'],
			'https://example.org/favicon.ico' => [302, 'gopher://example.org/'],
		]);

		$this->assertNull($service->find('https://example.org/'));
		$this->assertSame(['https://example.org/', 'https://example.org/favicon.ico'], $this->requested);
	}

	public function testGivesUpAfterTooManyRedirects(): void {
		$responses = [];
		for ($i = 0; $i < 10; $i++) {
			$responses["https://example.org/$i"] = [302, '/' . ($i + 1)];
		}
		$service = $this->service($responses);

		$this->assertNull($service->find('https://example.org/0'));
		// The first request and five redirects; the sixth redirect is not followed.
		$this->assertSame(array_map(fn (int $i): string => "https://example.org/$i", range(0, 5)), array_slice($this->requested, 0, 6));
		$this->assertNotContains('https://example.org/6', $this->requested);
	}

	public function testOnlyHttpAddressesAreFetched(): void {
		$this->expectException(\InvalidArgumentException::class);

		$this->service([])->find('file:///etc/passwd');
	}

	#[DataProvider('addresses')]
	public function testResolvesRelativeAddresses(string $href, ?string $expected): void {
		$this->assertSame($expected, FaviconService::resolve('https://example.org:8443/a/b/page.html?x=1', $href));
	}

	/**
	 * @return array<string, array{string, ?string}>
	 */
	public static function addresses(): array {
		return [
			'absolute' => ['http://cdn.example/i.png', 'http://cdn.example/i.png'],
			'protocol relative' => ['//cdn.example/i.png', 'https://cdn.example/i.png'],
			'root relative' => ['/i.png', 'https://example.org:8443/i.png'],
			'relative' => ['i.png', 'https://example.org:8443/a/b/i.png'],
			'parent' => ['../i.png', 'https://example.org:8443/a/i.png'],
			'data URI' => ['data:image/png;base64,AAAA', null],
			'javascript' => ['javascript:alert(1)', null],
		];
	}

	public function testRecognisesImageTypesByContent(): void {
		$this->assertSame('image/svg+xml', FaviconService::imageType('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'));
		$this->assertSame('image/jpeg', FaviconService::imageType("\xff\xd8\xff\xe0data"));
		$this->assertSame('image/webp', FaviconService::imageType('RIFF1234WEBPdata'));
		$this->assertNull(FaviconService::imageType('<!doctype html><html></html>'));
	}
}

/**
 * Stream wrapper behind FaviconServiceTest::trickle().
 */
class TrickleStream {
	public static string $body = '';
	public static int $reads = 0;
	/** @var ?\Closure(): void */
	public static ?\Closure $onRead = null;

	/** @var resource|null */
	public $context;
	private int $position = 0;

	public function stream_open(): bool {
		return true;
	}

	public function stream_read(int $count): string {
		self::$reads++;
		(self::$onRead)?->__invoke();
		return substr(self::$body, $this->position++, 1);
	}

	public function stream_eof(): bool {
		return $this->position >= strlen(self::$body);
	}

	/** Timeouts cannot be set on it, which stream_set_timeout() then reports by returning false. */
	public function stream_set_option(): bool {
		return false;
	}
}
