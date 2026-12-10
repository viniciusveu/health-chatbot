import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  IntrinsicException,
  Logger,
  Optional,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import { BaseRpcExceptionFilter, RpcException } from '@nestjs/microservices';
import { describeError, stackFrames } from '@app/shared/helpers';

/**
 * Nest's default handlers log an unexpected error with its message, and a
 * message can quote the input: a Prisma error lists the values it was given
 * (a patient's number and message), a JSON parse error quotes the body.
 * This filter answers exactly as Nest does, over HTTP and RabbitMQ, but logs
 * only the error's class, status, code and stack frames.
 */
@Catch()
export class RedactedExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionsHandler');
  private readonly rpcFilter = new BaseRpcExceptionFilter();

  constructor(@Optional() private readonly adapterHost?: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const isRpc = host.getType() === 'rpc';
    const unexpected = unexpectedError(exception, isRpc);

    if (unexpected) {
      this.logger.error(describeError(unexpected), stackFrames(unexpected));
      exception = silenced(exception);
    }

    return isRpc
      ? this.rpcFilter.catch(exception, host)
      : new BaseExceptionFilter(this.adapterHost?.httpAdapter).catch(
          exception,
          host,
        );
  }
}

/** The error Nest's own handler would log, if any. */
function unexpectedError(exception: unknown, isRpc: boolean): unknown {
  if (exception instanceof IntrinsicException) return undefined;
  if (!isRpc) {
    return exception instanceof HttpException ? undefined : exception;
  }
  if (!(exception instanceof RpcException)) return exception;
  const inner = exception.getError();
  return inner instanceof Error && inner !== exception ? inner : undefined;
}

/**
 * A stand-in that Nest answers the same way but does not log. An HTTP error
 * from Express middleware, such as body-parser's 400 or 413, keeps its status
 * and public message.
 */
function silenced(exception: unknown): IntrinsicException {
  const quiet = new IntrinsicException();
  const source = exception as Partial<
    Record<'expose' | 'statusCode' | 'status' | 'message', unknown>
  >;
  if (
    typeof source?.expose === 'boolean' &&
    Number.isInteger(source.statusCode)
  ) {
    Object.assign(quiet, {
      expose: source.expose,
      statusCode: source.statusCode,
      status: source.status,
      message: source.message,
    });
  }
  return quiet;
}
