function describeCollection(collection) {
  const reportIds = (reports) => (reports ?? []).map(({ reportId }) => reportId);
  return {
    usagePage: collection.usagePage,
    usage: collection.usage,
    type: collection.type,
    inputReportIds: reportIds(collection.inputReports),
    outputReportIds: reportIds(collection.outputReports),
    featureReportIds: reportIds(collection.featureReports),
    children: (collection.children ?? []).map(describeCollection),
  };
}

export async function inspectHid(hid) {
  // VID/PID is not confirmed, so leave identification to the native chooser.
  const devices = await hid.requestDevice({ filters: [] });
  return devices.map((device) => ({
    productName: device.productName,
    vendorId: `0x${device.vendorId.toString(16).padStart(4, '0')}`,
    productId: `0x${device.productId.toString(16).padStart(4, '0')}`,
    collections: device.collections.map(describeCollection),
  }));
}

if (typeof document !== 'undefined') {
  const button = document.querySelector('#inspect');
  const status = document.querySelector('#status');
  const results = document.querySelector('#results');
  const hid = navigator.hid;
  if (!globalThis.isSecureContext || !hid) {
    status.textContent = 'WebHID를 사용할 수 없습니다. Chrome에서 localhost 또는 HTTPS 주소로 여세요.';
  } else {
    button.disabled = false;
    status.textContent = '장치를 선택하세요.';
    button.addEventListener('click', async () => {
      button.disabled = true;
      results.textContent = '';
      status.textContent = '장치 선택을 기다리는 중입니다.';
      try {
        const devices = await inspectHid(hid);
        if (devices.length === 0) {
          status.textContent = '선택된 장치가 없습니다. USB 연결과 Chrome 장치 목록을 확인하세요.';
        } else {
          results.textContent = JSON.stringify(devices, null, 2);
          status.textContent = `선택한 HID 장치 ${devices.length}개의 메타데이터입니다. Report 접근은 미검증입니다.`;
        }
      } catch (error) {
        status.textContent = error?.name === 'SecurityError' || error?.name === 'NotAllowedError'
          ? 'Chrome에서 HID 접근을 허용하지 않았습니다. 사이트 권한과 브라우저 정책을 확인하세요.'
          : `HID 장치 선택 실패 (${error?.name ?? '오류'}).`;
      } finally {
        button.disabled = false;
      }
    });
  }
}
