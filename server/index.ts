import { app } from './app';
import { APP_MODE } from './mode';

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => console.log(`${APP_MODE === 'mcs' ? 'MCS compliance app' : 'Quote builder'} on http://localhost:${port}`));
