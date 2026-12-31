import { Smartphone } from 'lucide-react';
import { formatClock } from './format';
import { QrCode } from './QrCode';
import type { CompanionControls } from './useCompanion';
import { useNow } from './useNow';

export function PhoneRemotePanel({
  companion,
  focusLeft,
}: {
  companion: CompanionControls;
  focusLeft?: string;
}) {
  const { available, status, starting } = companion;
  const { active, url, pin, expiresAtMs, error } = status;
  const now = useNow(1000, active);
  const remainingMs = expiresAtMs === undefined ? null : expiresAtMs - now;
  const expired = remainingMs !== null && remainingMs <= 0;

  return (
    <section className="settings-card phone-remote" aria-label="Phone Remote and Quick Setup">
      <div className="card-title-row">
        <Smartphone size={24} aria-hidden="true" />
        <h2>Phone Remote &amp; Quick Setup</h2>
        {available && (
          <span className={active ? 'badge ok' : 'badge'}>
            {active ? 'On' : starting ? 'Starting' : 'Off'}
          </span>
        )}
      </div>
      {!available ? (
        <p>Available on Fire TV / Vega OS app. Install VegaPulse on the TV to use your phone as a remote.</p>
      ) : (
        <>
          {active ? (
            url && pin ? (
              <div className="pair-grid">
                <QrCode text={url} label={`QR code for ${url}`} />
                <div className="pair-steps">
                  <p>Scan with your phone, or open this address on the same Wi-Fi:</p>
                  <strong className="pair-url">{url.replace(/^http:\/\//, '')}</strong>
                  <p>Then enter this PIN:</p>
                  <strong className={expired ? 'pair-pin expired' : 'pair-pin'} aria-label={`PIN ${pin}`}>
                    {pin}
                  </strong>
                  {remainingMs !== null && (
                    <p role="status">
                      {expired
                        ? 'This PIN has expired. Paired phones stay connected.'
                        : `PIN expires in ${formatClock(remainingMs)}`}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p role="alert">This TV has no Wi-Fi address yet. Connect it to your network and try again.</p>
            )
          ) : (
            <p>Play, skip, change themes and send server addresses from a phone browser.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="button-row">
            <button
              type="button"
              data-focusable="true"
              data-focus-left={focusLeft}
              className={active ? 'btn-secondary' : 'btn-primary'}
              onClick={active ? companion.stop : starting ? undefined : companion.start}
            >
              {active ? 'Turn off Phone Remote' : starting ? 'Starting...' : 'Turn on Phone Remote'}
            </button>
            {active && (
              <button
                type="button"
                data-focusable="true"
                className="btn-ghost"
                onClick={companion.renewPin}
              >
                New PIN (unpairs phones)
              </button>
            )}
          </div>
        </>
      )}
      <p className="fine-print">
        Only enabled while turned on; local Wi-Fi only; never accepts passwords.
      </p>
    </section>
  );
}
