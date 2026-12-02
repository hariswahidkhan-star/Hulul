import { bootstrapAdmin } from './auth';
import { app } from './app';
import { setGatewayBase } from './ai/gateway';
import { startWorker } from './ai/knowledge';

const PORT = Number(process.env.PORT ?? 4000);

const boot = bootstrapAdmin();
if (boot) {
  console.log('────────────────────────────────────────────────────────────');
  console.log(' Initial administrator account created');
  console.log(`   Email:    ${boot.email}`);
  if (boot.generated) console.log(`   Password: ${boot.password}   (you will be asked to change it)`);
  else console.log('   Password: (from HULUL_ADMIN_PASSWORD)');
  console.log('────────────────────────────────────────────────────────────');
}

app.listen(PORT, () => {
  setGatewayBase(`http://127.0.0.1:${PORT}`);
  startWorker();
  console.log(`Hulul Financial Intelligence API listening on http://localhost:${PORT}`);
});
