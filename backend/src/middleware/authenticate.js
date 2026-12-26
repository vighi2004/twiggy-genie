import jwt from 'jsonwebtoken';
import User from '../models/User.js';

const JWT_ALGORITHM = 'HS256';

function jwtConfig() {
  const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE, JWT_EXPIRES_IN } = process.env;
  if (!JWT_SECRET || JWT_SECRET.length < 32 || !JWT_ISSUER || !JWT_AUDIENCE || !JWT_EXPIRES_IN) {
    throw new Error('JWT authentication is not configured.');
  }
  return { secret: JWT_SECRET, issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: JWT_EXPIRES_IN };
}

export function validateJwtConfig() {
  jwtConfig();
}

export function createAccessToken(userId) {
  const config = jwtConfig();
  return jwt.sign({}, config.secret, {
    algorithm: JWT_ALGORITHM,
    subject: String(userId),
    issuer: config.issuer,
    audience: config.audience,
    expiresIn: config.expiresIn,
  });
}

export async function authenticate(request, response, next) {
  try {
    const authorization = request.get('authorization') ?? '';
    const match = /^Bearer ([^\s]+)$/i.exec(authorization);
    if (!match) return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'A valid bearer token is required.' } });

    const config = jwtConfig();
    const claims = jwt.verify(match[1], config.secret, {
      algorithms: [JWT_ALGORITHM], issuer: config.issuer, audience: config.audience,
    });
    if (typeof claims !== 'object' || typeof claims.sub !== 'string' || !/^[a-f\d]{24}$/i.test(claims.sub)) {
      return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'The bearer token is invalid.' } });
    }
    const user = await User.findById(claims.sub).select('-passwordHash');
    if (!user) return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'The bearer token is invalid.' } });
    request.user = user;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError' || error.name === 'NotBeforeError') {
      return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'The bearer token is invalid or expired.' } });
    }
    return next(error);
  }
}
