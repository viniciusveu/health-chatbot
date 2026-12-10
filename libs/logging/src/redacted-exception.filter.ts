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
    const httpFilter = new BaseExceptionFilter(this.adapterHost?.httpAdapter);
    const unexpected = unexpectedError(exception, isRpc);

    if (unexpected) {
      this.logger.error(
        describeError(unexpected.error),
        stackFrames(unexpected.error),
      );
      exception = silenced(exception, httpFilter);
    }

    return isRpc
      ? this.rpcFilter.catch(exception, host)
      : httpFilter.catch(exception, host);
  }
}

/** The error Nest's own handler would log, if any (`throw null` included). */
function unexpectedError(
  exception: unknown,
  isRpc: boolean,
): { error: unknown } | undefined {
  if (exception instanceof IntrinsicException) return undefined;
  if (!isRpc) {
    return exception instanceof HttpException
      ? undefined
      : { error: exception };
  }
  if (!(exception instanceof RpcException)) return { error: exception };
  const inner = exception.getError();
  return inner instanceof Error && inner !== exception
    ? { error: inner }
    : undefined;
}

/**
 * A stand-in that Nest answers the same way but does not log. Whatever Nest
 * treats as an HTTP error (body-parser's 400 and 413, a thrown
 * `{ statusCode, message }`) keeps its status and public message.
 */
function silenced(
  exception: unknown,
  httpFilter: BaseExceptionFilter,
): IntrinsicException {
  const quiet = new IntrinsicException();
  if (httpFilter.isHttpError(exception)) {
    // Shaped as an "http-errors" error, with the message Nest would send.
    Object.assign(quiet, {
      statusCode: exception.statusCode,
      status: exception.statusCode,
      expose: true,
      message: httpFilter.getHttpErrorMessage(exception),
    });
  }
  return quiet;
}
