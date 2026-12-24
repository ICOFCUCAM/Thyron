// Prints a new VAPID key pair for Web Push (M21), for the operator at deployment.
// Put the two values in the deployment's secret store as WEB_PUSH_VAPID_PUBLIC_KEY and
// WEB_PUSH_VAPID_PRIVATE_KEY. Never commit them; the private key stays server-side.
// Rotating the pair means every device subscribes again.
import { generateKeyPairSync } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pub = publicKey.export({ format: 'jwk' });
const priv = privateKey.export({ format: 'jwk' });
const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
process.stdout.write(`WEB_PUSH_VAPID_PUBLIC_KEY=${raw.toString('base64url')}\nWEB_PUSH_VAPID_PRIVATE_KEY=${priv.d}\n`);
