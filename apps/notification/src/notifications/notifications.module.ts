import {Module} from '@nestjs/common';
import {MessagingLifecycle} from './lifecycle.js';
import {NotificationsService} from './notifications.service.js';

@Module({providers: [NotificationsService, MessagingLifecycle]})
export class NotificationsModule {}
