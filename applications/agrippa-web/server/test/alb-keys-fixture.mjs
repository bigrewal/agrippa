import { AlbJwtVerifier } from 'aws-jwt-verify';

// The gateway still uses AWS's verifier to check the signature, ALB and app client.
const create = AlbJwtVerifier.create;
AlbJwtVerifier.create = function fixture(properties, options) {
  const verifier = create.call(this, properties, options);
  verifier.cacheJwks({ keys: [JSON.parse(process.env.AGRIPPA_FIXTURE_ALB_KEY)] });
  return verifier;
};
