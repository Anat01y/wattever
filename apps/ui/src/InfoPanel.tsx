import { rich, t } from './i18n';

const link = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer">{text}</a>;

export function InfoPanel() {
  return (
    <article className="info">
      <h2>{t('Before you connect a battery')}</h2>
      <p className="lead">{t('A battery on the output can push current back into the supply. DPS-150 users have reported a dead supply and dead chargers.')}</p>

      <h3>{t('What can happen')}</h3>
      <p>{t('A battery is a power source too. If the supply loses its input while a 12 V battery is connected, for example because the charger is unplugged or the power fails, battery voltage can reach the USB-C input. One DPS-150 owner reports that this destroyed both the supply and the USB-C charger. Another lost a charger while reviving a 9 V battery.')}</p>
      <p>{t('FNIRSI lists reverse protection for the output, but its own product page strongly recommends adding a reverse-current protection module, such as a Schottky diode, when charging batteries. It gives the same advice for the DPS-150P. We found no damage reports for that model, and no version of either that is confirmed to be safe without one.')}</p>

      <h3>{t('What to do')}</h3>
      <ol>
        <li><strong>{t('Put a Schottky diode or ideal-diode module in the positive output lead.')}</strong> {t('Choose one rated above your battery voltage and charging current.')}</li>
        <li><strong>{t('Measure the voltage at the battery.')}</strong> {t('A Schottky diode drops roughly 0.3 to 0.5 V, so the battery gets less than the screen shows. Don’t raise the setting to make up for it: the drop shrinks as the current falls, and the battery could be overcharged.')}</li>
        <li><strong>{t('Disconnect the battery first.')}</strong> {t('Then unplug or switch off the supply’s input.')}</li>
        <li><strong>{t('Add a fuse close to the battery.')}</strong> {t('It limits a short circuit, but does not stop voltage from feeding back.')}</li>
        <li><strong>{t('Don’t leave it unattended.')}</strong> {t('A power cut has the same effect as unplugging the input.')}</li>
      </ol>

      <h3>{t('Check the polarity')}</h3>
      <p>{t('Swapping plus and minus is a different fault. The supply has reverse-connection protection (shown as REP), but we found no test of how well it works. Check with a multimeter before connecting.')}</p>

      <h3>{t('Sources')}</h3>
      <ul>
        <li>{rich('{first} and {second}, manufacturer’s battery advice', { first: link('https://www.fnirsi.com/products/dps-150', 'FNIRSI: DPS-150'), second: link('https://www.fnirsi.com/products/dps-150p', 'DPS-150P') })}</li>
        <li>{link('https://www.eevblog.com/forum/testgear/new-miniature-programmable-dc-power-supply-fnirsi-dps-150/125/', t('EEVblog forum'))}: {t('12 V battery, supply and charger lost')}</li>
        <li>{link('https://www.eevblog.com/forum/testgear/new-miniature-programmable-dc-power-supply-fnirsi-dps-150/100/', t('EEVblog forum'))}: {t('9 V battery, charger lost')}</li>
      </ul>
      <p className="note">{t('These are user reports, not lab tests. Checked in December 2026.')}</p>
    </article>
  );
}
