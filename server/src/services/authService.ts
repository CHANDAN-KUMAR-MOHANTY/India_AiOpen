import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Database } from '../db/database.js';
import type { AppConfig } from '../config/env.js';
import {
  createHttpError,
  type AuthTokenPayload,
  type PublicUser,
  type UserRole,
} from '../types/index.js';

interface UserRow {
  [column: string]: unknown;
  id: string | number;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
  can_upload_photos: boolean;
  created_at: string | Date;
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: Number(row.id),
    email: row.email,
    name: row.name,
    role: row.role,
    canUploadPhotos: Boolean(row.can_upload_photos),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/**
 * Auth service:
 * - Signup ALWAYS assigns role = 'fan' (ignores any role sent by client).
 * - Passwords are salted & hashed with bcrypt.
 * - Tokens are signed JWTs (HS256) with secret from environment variables.
 */
export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly config: AppConfig
  ) {}

  private signToken(user: PublicUser): string {
    const payload: AuthTokenPayload = {
      sub: String(user.id),
      email: user.email,
      name: user.name,
      role: user.role,
    };
    return jwt.sign(payload, this.config.jwtSecret, {
      expiresIn: this.config.jwtExpiresIn as jwt.SignOptions['expiresIn'],
    });
  }

  async signup(input: {
    email: string;
    password: string;
    name: string;
  }): Promise<{ token: string; user: PublicUser }> {
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim();
    const canUploadPhotos = this.config.photoUploadAllowlist.includes(email);

    const existing = await this.db.query<{ id: string | number }>(
      `SELECT id FROM users WHERE LOWER(email) = $1`,
      [email]
    );
    if (existing.rows.length > 0) {
      throw createHttpError(409, 'An account with this email already exists.', 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(input.password, 10);

    // Role is hardcoded to 'fan' at both application and SQL default level.
    const inserted = await this.db.query<UserRow>(
      `INSERT INTO users (email, password_hash, name, role, can_upload_photos)
       VALUES ($1, $2, $3, 'fan', $4)
       RETURNING id, email, password_hash, name, role, can_upload_photos, created_at`,
      [email, passwordHash, name, canUploadPhotos]
    );

    const user = toPublicUser(inserted.rows[0]);
    const token = this.signToken(user);
    return { token, user };
  }

  async login(input: {
    email: string;
    password: string;
  }): Promise<{ token: string; user: PublicUser }> {
    const email = input.email.trim().toLowerCase();

    const result = await this.db.query<UserRow>(
      `SELECT id, email, password_hash, name, role, can_upload_photos, created_at
       FROM users
       WHERE LOWER(email) = $1`,
      [email]
    );

    if (result.rows.length === 0) {
      throw createHttpError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const row = result.rows[0];
    const ok = await bcrypt.compare(input.password, row.password_hash);
    if (!ok) {
      throw createHttpError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const user = toPublicUser(row);
    const token = this.signToken(user);
    return { token, user };
  }

  verifyToken(token: string): AuthTokenPayload {
    try {
      const decoded = jwt.verify(token, this.config.jwtSecret) as jwt.JwtPayload;
      if (!decoded || !decoded.sub || !decoded.email || !decoded.role) {
        throw createHttpError(401, 'Invalid token payload.', 'INVALID_TOKEN');
      }
      return {
        sub: String(decoded.sub),
        email: String(decoded.email),
        name: String(decoded.name ?? ''),
        role: decoded.role === 'admin' ? 'admin' : 'fan',
      };
    } catch {
      throw createHttpError(401, 'Missing, invalid, or expired Bearer token.', 'UNAUTHORIZED');
    }
  }

  async getUserById(id: number): Promise<PublicUser | null> {
    const result = await this.db.query<UserRow>(
      `SELECT id, email, password_hash, name, role, can_upload_photos, created_at
       FROM users
       WHERE id = $1`,
      [id]
    );
    return result.rows[0] ? toPublicUser(result.rows[0]) : null;
  }
}
