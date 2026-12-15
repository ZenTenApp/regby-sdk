import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { startNetwork } from './wiring';

const container = document.getElementById('root');
if (container === null) throw new Error('index.html has no #root');
const root = createRoot(container);

startNetwork().then(
  (network) => {
    root.render(
      <StrictMode>
        <App network={network} />
      </StrictMode>,
    );
  },
  (err: unknown) => {
    root.render(<p>Could not start: {String(err)}</p>);
  },
);
