import qrcode from 'qrcode-generator';
import { startShare, stopShare, useApp } from './store';

function Qr({ text }: { text: string }) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return <svg className="qr" viewBox={`-4 -4 ${size + 8} ${size + 8}`} role="img" aria-label="QR code that opens the remote"><rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" /><path d={path} fill="#000" /></svg>;
}

export function SharePanel() {
  const { sharing } = useApp();
  return (
    <section>
      <h2>Phone remote</h2>
      <p>Control this supply from an iPhone, iPad or Android phone on the same Wi-Fi.</p>
      {sharing ? (
        <>
          <Qr text={`${sharing.url}#${sharing.code}`} />
          <p>Scan this, or open <strong>{sharing.url}</strong> and enter <strong className="code">{sharing.code}</strong></p>
          <p role="status">{sharing.locked ? 'Pairing is locked after too many wrong codes. Turn sharing off and on for a new code.' : sharing.phones === 1 ? '1 phone connected' : `${sharing.phones} phones connected`}</p>
          <p className="note">Page not loading on the phone? Your computer’s firewall may be blocking it. On a Mac, allow WattEver under System Settings, Network, Firewall, Options.</p>
          <button onClick={() => void stopShare()}>Turn off sharing</button>
        </>
      ) : <button onClick={() => void startShare()}>Share over Wi-Fi</button>}
      <p className="note">Each new phone needs the code and your approval here. The connection is not encrypted, so only use it on a network you trust.</p>
    </section>
  );
}
