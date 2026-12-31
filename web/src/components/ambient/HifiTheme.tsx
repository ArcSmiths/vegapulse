import type { AudioQualityInfo } from '../../providers/types';
import { AmbientArt } from './AmbientArt';
import { SpectrumBars } from './SpectrumBars';
import type { AmbientScene } from './types';
import { VuMeter } from './VuMeter';

/** Only what the source reported. Unknown values are left out instead of guessed. */
function telemetry(info: AudioQualityInfo | undefined, source: string) {
  return [
    ['Codec', info?.codec?.trim().toUpperCase()],
    ['Bit depth', info?.bitDepth ? `${info.bitDepth}-bit` : null],
    ['Sample rate', info?.sampleRateHz ? `${info.sampleRateHz / 1000} kHz` : null],
    ['Bitrate', info?.bitrateKbps ? `${info.bitrateKbps} kbps` : null],
    ['Path', info?.isLive ? 'Live stream' : info?.directPlay ? 'Direct Play' : null],
    ['Source', source],
  ].filter((row): row is [string, string] => Boolean(row[1]));
}

export function HifiTheme({ scene }: { scene: AmbientScene }) {
  const { track, artist, album, artUrl, live, audio } = scene;
  return (
    <div className={audio ? 'ambient-drift hifi-stage' : 'ambient-drift hifi-stage no-meters'}>
      <header className="hifi-track">
        <div className="hifi-art">
          <AmbientArt url={artUrl} live={live} />
        </div>
        <div>
          <h1>{track.name}</h1>
          <p>{[artist, album].filter(Boolean).join('  /  ')}</p>
        </div>
      </header>
      {audio && (
        <>
          <div className="hifi-meters">
            <VuMeter label="Average" audio={audio} />
            <VuMeter label="Peak" audio={audio} />
          </div>
          <div className="hifi-spectrum">
            <SpectrumBars audio={audio} />
          </div>
        </>
      )}
      <dl className="hifi-telemetry" aria-label="Audio quality">
        {telemetry(track.audioQuality, scene.source).map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
