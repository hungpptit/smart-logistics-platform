import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { UnauthorizedException, ForbiddenException } from './error.middleware';

export interface UserPayload {
  id: string;
  username: string;
  email: string;
  roles: string[];
  permissions: string[];
}

export interface RequestWithUser extends Request {
  user?: UserPayload;
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

function verifyToken(token: string): { id?: string } | null {
  try {
    return jwt.verify(token, env.jwtSecret) as { id?: string };
  } catch {
    return null;
  }
}

/**
 * Load an ACTIVE user with role + flattened permissions and map it to the
 * request payload. Returns null when the user does not exist or is inactive.
 */
async function loadUserPayload(userId: string): Promise<UserPayload | null> {
  const user = await prisma.user.findFirst({
    where: { id: userId, status: 'ACTIVE' },
    include: {
      staff: { select: { email: true } },
      customer: { select: { email: true } },
      role: {
        include: {
          rolePermissions: { include: { permission: { select: { permissionCode: true } } } },
        },
      },
    },
  });

  if (!user) return null;

  const permissions = user.role
    ? Array.from(new Set(user.role.rolePermissions.map((rp) => rp.permission.permissionCode)))
    : [];

  return {
    id: user.id,
    username: user.username,
    email: user.staff?.email || user.customer?.email || '',
    roles: user.role ? [user.role.roleCode] : [],
    permissions,
  };
}

export const authMiddleware = async (req: RequestWithUser, _res: Response, next: NextFunction) => {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new UnauthorizedException('Thiếu token xác thực hoặc token không hợp lệ');
    }

    const decoded = verifyToken(token);
    if (!decoded?.id) {
      throw new UnauthorizedException('Token xác thực không hợp lệ hoặc đã hết hạn');
    }

    const payload = await loadUserPayload(decoded.id);
    if (!payload) {
      throw new UnauthorizedException('Người dùng không tồn tại hoặc đã bị ngừng hoạt động');
    }

    req.user = payload;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Optional auth: attaches req.user when a valid Bearer token is present,
 * otherwise continues anonymously without raising an error.
 */
export const optionalAuthMiddleware = async (req: RequestWithUser, _res: Response, next: NextFunction) => {
  try {
    const token = extractBearerToken(req);
    const decoded = token ? verifyToken(token) : null;
    if (decoded?.id) {
      const payload = await loadUserPayload(decoded.id);
      if (payload) req.user = payload;
    }
  } catch {
    // Anonymous access is allowed; swallow lookup errors.
  }
  next();
};

/** Require ALL listed permissions (ADMIN bypasses). */
export const requirePermissions = (requiredPermissions: string[]) => {
  return (req: RequestWithUser, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new UnauthorizedException('Yêu cầu xác thực tài khoản người dùng'));
    }
    if (req.user.roles.includes('ADMIN')) {
      return next();
    }
    const hasAll = requiredPermissions.every((perm) => req.user!.permissions.includes(perm));
    if (!hasAll) {
      return next(new ForbiddenException('Bạn không có đủ quyền hạn để thực hiện hành động này'));
    }
    next();
  };
};

/** Require ANY of the listed roles. */
export const requireRoles = (allowedRoles: string[]) => {
  return (req: RequestWithUser, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new UnauthorizedException('Yêu cầu xác thực tài khoản người dùng'));
    }
    if (!allowedRoles.some((role) => req.user!.roles.includes(role))) {
      return next(new ForbiddenException('Bạn không có vai trò phù hợp để truy cập tài nguyên này'));
    }
    next();
  };
};
