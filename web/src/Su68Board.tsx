import type { CSSProperties, ReactNode } from 'react';
import { su68KeyBox, su68LayoutRows, type Su68Key } from './su68Layout';

type Su68BoardProps = {
  /** Draws one key; place `style` on the element so it lands on the vendor geometry. */
  renderKey: (key: Su68Key, style: CSSProperties) => ReactNode;
  /** When set, the board is a labelled group. */
  label?: string;
  className?: string;
};

// Every keyboard-shaped grid in Studio draws through this board, so the keys
// keep MMPanel's stock J2W68 proportions (su68Layout.ts) and scale with the
// container. DOM order stays row-major for tab order.
export function Su68Board({ renderKey, label, className }: Su68BoardProps) {
  return (
    <div className={`su68-board${className ? ` ${className}` : ''}`} {...(label ? { role: 'group', 'aria-label': label } : {})}>
      {su68LayoutRows.map((keys, row) => (
        <div className="key-row" key={row}>
          {keys.map(key => renderKey(key, su68KeyBox(key)))}
        </div>
      ))}
    </div>
  );
}
