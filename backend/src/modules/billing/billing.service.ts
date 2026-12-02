import { Injectable, Logger, ServiceUnavailableException, BadGatewayException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Payriff, parseOrderCallback } from '@payriff-sdk/node';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private readonly payriff: Payriff | null;
  private readonly publicUrl: string;
  readonly pack: { credits: number; price: number; oldPrice: number; currency: string };

  constructor(private prisma: PrismaService, config: ConfigService) {
    const appKey = config.get<string>('PAYRIFF_APP_KEY');
    // Without a Payriff key the product stays free: nothing is charged and nothing can be bought.
    this.payriff = appKey ? new Payriff({ appKey }) : null;
    this.publicUrl = config.get('PUBLIC_URL', 'https://miqyas.site').replace(/\/$/, '');
    this.pack = {
      credits: Number(config.get('PACK_CREDITS', 3)),
      price: Number(config.get('PACK_PRICE', 0.99)),
      oldPrice: Number(config.get('PACK_OLD_PRICE', 5.29)),
      currency: config.get('PACK_CURRENCY', 'USD'),
    };
  }

  get enabled() {
    return !!this.payriff;
  }

  async info(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { credits: true } });
    return { enabled: this.enabled, credits: user?.credits ?? 0, pack: this.pack };
  }

  async checkout(userId: string, language: string) {
    if (!this.payriff) throw new ServiceUnavailableException('Payments are not active yet');

    const payment = await this.prisma.payment.create({
      data: { userId, amount: this.pack.price, currency: this.pack.currency, credits: this.pack.credits },
    });
    try {
      const order = await this.payriff.orders.create({
        amount: this.pack.price,
        currency: this.pack.currency as any,
        language: (language === 'en' ? 'EN' : 'AZ') as any,
        description: `Upscale: ${this.pack.credits} videos`,
        callbackUrl: `${this.publicUrl}/api/billing/callback`,
        requestRrn: payment.id,
      });
      await this.prisma.payment.update({ where: { id: payment.id }, data: { orderId: order.orderId } });
      return { paymentUrl: order.paymentUrl };
    } catch (e: any) {
      this.logger.error(`Payriff order failed: ${e?.code || ''} ${e?.message || e}`);
      await this.prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } });
      throw new BadGatewayException('The payment could not be started');
    }
  }

  /** Payriff callbacks are not signed, so the body is only a hint: the order state is always read back from Payriff. */
  async handleCallback(body: unknown) {
    try {
      const { orderId } = parseOrderCallback(body as any);
      if (orderId) await this.settle(orderId);
    } catch (e: any) {
      this.logger.warn(`Ignored Payriff callback: ${e?.message || e}`);
    }
  }

  /** Called when the customer returns from the payment page, in case the callback was missed. */
  async sync(userId: string) {
    const pending = await this.prisma.payment.findMany({
      where: { userId, status: 'PENDING', orderId: { not: null }, createdAt: { gt: new Date(Date.now() - 24 * 3600 * 1000) } },
    });
    for (const p of pending) await this.settle(p.orderId!).catch(() => {});
    return this.info(userId);
  }

  private async settle(orderId: string) {
    if (!this.payriff) return;
    const payment = await this.prisma.payment.findUnique({ where: { orderId } });
    if (!payment || payment.status !== 'PENDING') return;

    const order = await this.payriff.orders.get(orderId);
    const status = String(order.paymentStatus);
    if (status === 'APPROVED') {
      // The status flip is the lock: a repeated callback finds nothing left to claim and adds no credits.
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.payment.updateMany({
          where: { id: payment.id, status: 'PENDING' },
          data: { status: 'PAID', paidAt: new Date() },
        });
        if (claimed.count === 1) {
          await tx.user.update({ where: { id: payment.userId }, data: { credits: { increment: payment.credits } } });
        }
      });
      this.logger.log(`Payment ${payment.id} approved: +${payment.credits} videos`);
    } else if (['DECLINED', 'CANCELED', 'CANCELLED', 'EXPIRED'].includes(status)) {
      await this.prisma.payment.updateMany({ where: { id: payment.id, status: 'PENDING' }, data: { status: 'FAILED' } });
    }
  }
}
