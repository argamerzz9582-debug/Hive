import { useState } from 'react';
import { PixelButton } from '@/components/PixelButton';
import { useStore } from '@/store/store';
import { en } from '@/i18n/strings';

/** First-run: name the office and clock in. */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const setSettings = useStore((s) => s.setSettings);
  const hiveName = useStore((s) => s.settings.hiveName);
  const [name, setName] = useState(hiveName);

  const start = () => {
    setSettings({ hiveName: name.trim() || 'Dunder Mifflin', onboarded: true });
    onDone();
  };

  return (
    <div className="onboarding">
      <div className="onboarding-card">
        <div className="onboarding-logo" aria-hidden>
          MD
        </div>
        <h1 className="onboarding-title">{en.onboarding.welcome}</h1>
        <p className="onboarding-body">{en.onboarding.body}</p>

        <label className="form-label" htmlFor="hive-name">
          {en.onboarding.nameQ}
        </label>
        <input
          id="hive-name"
          className="text-input onboarding-input"
          value={name}
          placeholder={en.onboarding.namePlaceholder}
          onChange={(e) => setName(e.target.value)}
          maxLength={32}
          enterKeyHint="go"
          onKeyDown={(e) => {
            if (e.key === 'Enter') start();
          }}
        />

        <PixelButton size="lg" fullWidth onClick={start}>
          {en.onboarding.start}
        </PixelButton>
        <p className="onboarding-note">{en.settings.offline}</p>
      </div>
    </div>
  );
}
