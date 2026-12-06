'use client';

import AppLayout from '@/components/layout/AppLayout';
import { DeviceProfileEditor } from '../profile-editor';

export default function NewDeviceProfilePage() {
  return <AppLayout compactNavigation><DeviceProfileEditor /></AppLayout>;
}
