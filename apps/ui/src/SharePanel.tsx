import qrcode from 'qrcode-generator';
import { rich, t } from './i18n';
import { startShare, stopShare, useApp } from './store';

function Qr({ text }: { text: string }) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return <svg className="qr" viewBox={`-4 -4 ${size + 8} ${size + 8}`} role="img" aria-label={t('QR code that opens the remote')}><rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" /><path d={path} fill="#000" /></svg>;
}

export function SharePanel() {
  const { sharing } = useApp();
  return (
    <section>
      <h2>{t('Phone remote')}</h2>
      <p>{t('Control this supply from an iPhone, iPad or Android phone on the same Wi-Fi.')}</p>
      {sharing ? (
        <>
          <Qr text={`${sharing.url}#${sharing.code}`} />
          <p>{rich('Scan this, or open {url} and enter {code}', { url: <strong dir="ltr">{sharing.url}</strong>, code: <strong className="code">{sharing.code}</strong> })}</p>
          <p role="status">{sharing.locked ? t('Pairing is locked after too many wrong codes. Turn sharing off and on for a new code.') : t('Phones connected: {count}', { count: sharing.phones })}</p>
          <p className="note">{t('Page not loading on the phone? Your computer’s firewall may be blocking it. On a Mac, allow WattEver under System Settings, Network, Firewall, Options.')}</p>
          <button onClick={() => void stopShare()}>{t('Turn off sharing')}</button>
        </>
      ) : <button onClick={() => void startShare()}>{t('Share over Wi-Fi')}</button>}
      <p className="note">{t('Each new phone needs the code and your approval here. The connection is not encrypted, so only use it on a network you trust.')}</p>
    </section>
  );
}
