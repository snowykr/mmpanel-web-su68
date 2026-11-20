const vendorId = 0x2233;
const productId = 0x0061;
const usagePage = 0x0c;
const usage = 0x00;
const settingsReportId = 0x04;
const settingsPayloadBits = 160;

// Only the WebHID descriptor fields used in the permission preview are modeled.
type HidReportItem = { reportSize?: number; reportCount?: number };
type HidReport = { reportId?: number; items?: readonly HidReportItem[] };
type HidCollection = {
  usagePage?: number;
  usage?: number;
  inputReports?: readonly HidReport[];
  outputReports?: readonly HidReport[];
};
export type HidDeviceMetadata = {
  vendorId: number;
  productId: number;
  collections: readonly HidCollection[];
};
export type HidChooser<T extends HidDeviceMetadata = HidDeviceMetadata> = {
  getDevices?(): Promise<readonly T[]>;
  requestDevice(options: { filters: { vendorId: number; productId: number; usagePage: number }[] }): Promise<readonly T[]>;
};

function hasSettingsReport(reports: readonly HidReport[] | undefined) {
  return reports?.some(({ reportId, items }) => {
    if (reportId !== settingsReportId || !items) return false;
    // Report items describe the payload only; reportId is a separate byte.
    let bits = 0;
    for (const { reportSize, reportCount } of items) {
      if (reportSize === undefined || reportCount === undefined) return false;
      bits += reportSize * reportCount;
    }
    return bits === settingsPayloadBits;
  }) ?? false;
}

export function isSu68SettingsDevice(device: HidDeviceMetadata) {
  return device.vendorId === vendorId && device.productId === productId
    && device.collections.some(collection => collection.usagePage === usagePage && collection.usage === usage
      && hasSettingsReport(collection.inputReports) && hasSettingsReport(collection.outputReports));
}

export async function requestSu68Device<T extends HidDeviceMetadata>(hid: HidChooser<T>): Promise<T> {
  const granted = hid.getDevices ? (await hid.getDevices()).filter(isSu68SettingsDevice) : [];
  if (granted.length > 1) throw new Error('Select exactly one SU68 settings interface (report 0x04).');
  if (granted.length === 1) return granted[0];
  const devices = await hid.requestDevice({ filters: [{ vendorId, productId, usagePage }] });
  const matches = devices.filter(isSu68SettingsDevice);
  if (matches.length !== 1) throw new Error('Select exactly one SU68 settings interface (report 0x04).');
  return matches[0];
}

export async function requestSu68Preview(hid: HidChooser): Promise<'selected' | 'empty' | 'mismatch'> {
  const granted = hid.getDevices ? (await hid.getDevices()).filter(isSu68SettingsDevice) : [];
  if (granted.length) return granted.length === 1 ? 'selected' : 'mismatch';
  const devices = await hid.requestDevice({ filters: [{ vendorId, productId, usagePage }] });
  if (!devices.length) return 'empty';

  // A single chooser selection can return several interfaces from the same device.
  const matches = devices.filter(isSu68SettingsDevice);
  return matches.length === 1 ? 'selected' : 'mismatch';
}
