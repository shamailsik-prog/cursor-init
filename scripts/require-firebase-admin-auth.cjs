"use strict"

/* eslint-disable @typescript-eslint/no-require-imports -- this file is the CJS require() proof */

/**
 * Load firebase-admin/auth with require(), then import one synthetic RSA JWK
 * through jwks-rsa's jose call. Run under Node 22 with
 * --no-experimental-require-module so this fails the same way Vercel's
 * serverExternalPackages loader fails when jose is ESM-only.
 * Synthetic key only. No credentials.
 */
const { generateKeyPairSync } = require("node:crypto")

require("firebase-admin/auth")

const { retrieveSigningKeys } = require("jwks-rsa/src/utils")
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
const jwk = publicKey.export({ format: "jwk" })
jwk.kid = "synthetic-kid"
jwk.use = "sig"
jwk.alg = "RS256"

retrieveSigningKeys([jwk])
  .then((keys) => {
    if (!Array.isArray(keys) || keys.length !== 1 || keys[0].kid !== "synthetic-kid") {
      console.error("unexpected signing keys")
      process.exit(2)
    }
    const pem = keys[0].getPublicKey()
    if (typeof pem !== "string" || !pem.includes("BEGIN PUBLIC KEY")) {
      console.error("public key was not a PEM")
      process.exit(3)
    }
    process.stdout.write("AUTH_REQUIRE_OK\n")
  })
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
