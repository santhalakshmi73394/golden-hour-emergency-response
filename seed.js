import 'dotenv/config';
import { seedAll, DEMO_PASSWORD } from './db.js';
seedAll();
console.log('Database seeded (users, hospitals, responders, ambulances, sample incidents).');
console.log(`Demo password for every account: ${DEMO_PASSWORD}`);
