import { Body, Controller, Get, HttpCode, Post, Query, Res, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { BillingService } from './billing.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('billing')
@Controller('api/billing')
export class BillingController {
  constructor(private billing: BillingService) {}

  @Get()
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @ApiOperation({ summary: 'Videos left and the pack on sale' })
  info(@CurrentUser('id') userId: string) {
    return this.billing.info(userId);
  }

  @Post('checkout')
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @ApiOperation({ summary: 'Start a Payriff payment for one pack' })
  checkout(@CurrentUser('id') userId: string, @Body('language') language: string) {
    return this.billing.checkout(userId, language);
  }

  @Post('sync')
  @ApiBearerAuth()
  @UseGuards(AuthGuard('jwt'))
  @HttpCode(200)
  @ApiOperation({ summary: 'Re-check pending payments after returning from Payriff' })
  sync(@CurrentUser('id') userId: string) {
    return this.billing.sync(userId);
  }

  @Post('callback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Payriff server-to-server notification' })
  async callback(@Body() body: unknown) {
    await this.billing.handleCallback(body);
    return { ok: true };
  }

  @Get('callback')
  @ApiOperation({ summary: 'Customer returning from the Payriff page' })
  back(@Query() _q: unknown, @Res() res: Response) {
    res.redirect(302, '/?payment=return');
  }
}
