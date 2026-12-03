import { Request, Response, NextFunction } from 'express';

import { Prisma } from '@prisma/client';

export class HttpException extends Error {
  public status: number;
  public errors?: any[];

  constructor(status: number, message: string, errors?: any[]) {
    super(message);
    this.status = status;
    this.errors = errors;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class BadRequestException extends HttpException {
  constructor(message: string = 'Yêu cầu không hợp lệ', errors?: any[]) {
    super(400, message, errors);
  }
}

export class UnauthorizedException extends HttpException {
  constructor(message: string = 'Không có quyền truy cập (Chưa đăng nhập hoặc phiên làm việc hết hạn)') {
    super(401, message);
  }
}

export class ForbiddenException extends HttpException {
  constructor(message: string = 'Bạn không có quyền truy cập tài nguyên này') {
    super(403, message);
  }
}

export class NotFoundException extends HttpException {
  constructor(message: string = 'Không tìm thấy tài nguyên yêu cầu') {
    super(404, message);
  }
}

export class ConflictException extends HttpException {
  constructor(message: string = 'Xung đột dữ liệu (Conflict)', errors?: any[]) {
    super(409, message, errors);
  }
}

export class BadGatewayException extends HttpException {
  constructor(message: string = 'Lỗi kết nối cổng thanh toán đối tác (Bad Gateway)', errors?: any[]) {
    super(502, message, errors);
  }
}

export const errorMiddleware = (
  error: any,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const isDev = process.env.NODE_ENV === 'development';
  const isHttp = error instanceof HttpException;
  const isPrismaError =
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof Prisma.PrismaClientInitializationError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientRustPanicError ||
    (typeof error?.name === 'string' && error.name.startsWith('Prisma'));

  const status = isHttp ? error.status : (error.status || 500);
  const summary = `[Error] ${req.method} ${req.originalUrl} - Status: ${status} - ${error?.name || 'Error'}: ${error?.message || ''}`;

  // 4xx are expected client errors: log one line. 5xx / unknown: log the full stack.
  if (status >= 500 || !isHttp || isPrismaError) {
    console.error(summary);
    console.error('[Error Details]', error);
  } else {
    console.warn(summary);
  }

  if (isHttp && !isPrismaError) {
    if (error.errors && error.errors.length > 0) {
      console.warn('[Validation Errors]', JSON.stringify(error.errors));
    }
    return res.status(status).json({
      success: false,
      message: error.message || 'Yêu cầu không hợp lệ',
      data: null,
      errors: error.errors || [],
    });
  }

  // Xử lý lỗi Prisma hoặc lỗi hệ thống không xác định:
  // Trả về thông điệp chung "Lỗi hệ thống, vui lòng thử lại" kèm errorCode.
  // Chi tiết lỗi chỉ được trả ra khi NODE_ENV === 'development'.
  const errorCode = error?.code || (error?.name ? error.name : 'INTERNAL_SERVER_ERROR');
  const responsePayload: any = {
    success: false,
    message: 'Lỗi hệ thống, vui lòng thử lại',
    errorCode,
    data: null,
    errors: isDev ? [error?.message || 'Unknown error'] : [],
  };

  if (isDev) {
    responsePayload.detail = error?.message;
    responsePayload.stack = error?.stack;
  }

  return res.status(status >= 400 && status < 600 ? status : 500).json(responsePayload);
};
