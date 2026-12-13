// Project constants shared by the header, the landing page and the JSON-LD block.
export const GITHUB_URL = 'https://github.com/AquilaXk/ConsorsOffice';
export const SPONSOR_URL = 'https://github.com/sponsors/AquilaXk';
export const RELEASES_URL = `${GITHUB_URL}/releases`;
export const DISCUSSIONS_URL = `${GITHUB_URL}/discussions`;

const LATEST = `${RELEASES_URL}/latest/download`;

// Release asset names carry no version, so these links stay valid for every release.
export const DOWNLOADS = {
	macosArm64: `${LATEST}/ConsorsOffice-macos-arm64.dmg`,
	macosX64: `${LATEST}/ConsorsOffice-macos-x64.dmg`,
	windowsX64: `${LATEST}/ConsorsOffice-windows-x64-setup.exe`,
	linuxDeb: `${LATEST}/ConsorsOffice-linux-x64.deb`,
	linuxRpm: `${LATEST}/ConsorsOffice-linux-x64.rpm`,
	linuxAppImage: `${LATEST}/ConsorsOffice-linux-x64.AppImage`,
	linuxArm64Deb: `${LATEST}/ConsorsOffice-linux-arm64.deb`,
	checksums: `${LATEST}/SHA256SUMS.txt`,
} as const;
