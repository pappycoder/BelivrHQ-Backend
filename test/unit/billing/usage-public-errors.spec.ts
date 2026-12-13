import { ArgumentsHost } from '@nestjs/common';
import { GlobalExceptionFilter } from '../../../src/common/filters/global-exception.filter';
describe('Public quota errors', () => {
  it.each(['forms', 'intake', 'FoRmS', 'InTaKe'])(
    'keeps church usage private on public %s entry',
    (resource) => {
      const response = { headersSent: false, status: jest.fn().mockReturnThis(), json: jest.fn() };
      const request = { url: `/api/v1/${resource}/public/token/submit`, method: 'POST' };
      const host = {
        switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
      } as unknown as ArgumentsHost;
      new GlobalExceptionFilter().catch(new Error('PLAN_LIMIT_REACHED:form_submissions'), host);
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({ code: 'SUBMISSIONS_UNAVAILABLE' }),
        }),
      );
      const body = response.json.mock.calls[0][0];
      expect(body.error.details).toBeUndefined();
      expect(body.error.message).not.toMatch(/limit|upgrade|[0-9]/i);
    },
  );
});
