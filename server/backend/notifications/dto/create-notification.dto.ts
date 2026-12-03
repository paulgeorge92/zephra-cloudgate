export class CreateNotificationDto {
  title: string;
  message: string;
  type?: string;
  userId?: string;
  metadata?: any;
}
