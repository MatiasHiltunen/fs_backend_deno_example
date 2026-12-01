import { JWTPayload, jwtVerify, SignJWT } from "npm:jose";

const JWT_SECRET = Deno.env.get("JWT_SECRET");

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is not set.");
}

const secret = new TextEncoder().encode(JWT_SECRET);

export async function createToken(payload: JWTPayload): Promise<string> {
  const jwt = await new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime("2h")
    .sign(secret);
  return jwt;
}

export async function verifyToken(token: string): Promise<JWTPayload> {
  try {
    const { payload } = await jwtVerify(token, secret);
    return payload;
  } catch (error) {
    throw new Error("Invalid token");
  }
}

const token = await createToken({ userId: 123, role: "admin" });

console.log("Generated Token:", token);

const verifiedPayload = await verifyToken(token);

console.log("Verified Payload:", verifiedPayload);
