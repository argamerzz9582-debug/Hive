import { Sheet } from '@/components/Sheet';

/** Credits — required by the LimeZu tileset licence, and polite about the rest. */
export function CreditsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} title="CREDITS & LICENSES" onClose={onClose}>
      <div className="credits">
        <section>
          <h3>Pixel art tilesets</h3>
          <p>
            Modern Interiors — RPG Tileset [16×16] by{' '}
            <a href="https://limezu.itch.io/" target="_blank" rel="noreferrer">
              LimeZu
            </a>
            , used under the Complete Version licence. Credits required — the link
            must stay here. The office map was built on these tilesets.
          </p>
        </section>
        <section>
          <h3>Office cast</h3>
          <p>
            Every character portrait and walking sprite is drawn procedurally —
            original artwork, no third-party sprites.
          </p>
        </section>
        <section>
          <h3>Concept & code lineage</h3>
          <p>
            Munder Difflin is the MIT-licensed desktop app by HarnessMD — this
            Android rebuild keeps its concept, features and assets. Floor engine
            lineage: shahar061/the-office (ISC).
          </p>
        </section>
        <section>
          <h3>Type</h3>
          <p>
            Press Start 2P, Inter, JetBrains Mono — all bundled, no runtime font
            CDNs.
          </p>
        </section>
        <section>
          <h3>Engines</h3>
          <p>
            Claude Code, Codex, Gemini CLI, Grok and friends are trademarks of
            their owners; this app runs them as local CLIs on your own
            subscriptions.
          </p>
        </section>
      </div>
    </Sheet>
  );
}
