import { app } from './app';
import { APP_MODE } from './mode';

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => console.log(`${{ quotes: 'Quote builder', mcs: 'MCS compliance app', projects: 'Projects app', hub: 'Hub' }[APP_MODE]} on http://localhost:${port}`));
