'use client';

import { useParams } from 'next/navigation';
import AppLayout from '@/components/layout/AppLayout';
import { getDeviceProfile } from '@/lib/api';
import { SectionError, SectionLoading, useDeviceData } from '../../../[id]/device-detail-ui';
import { DeviceProfileEditor } from '../../profile-editor';
import { ProfileHeader, profileHref } from '../../profile-ui';

export default function EditDeviceProfilePage() {
  const { id } = useParams<{ id: string }>();
  return <AppLayout compactNavigation><ProfileEditorLoader key={id} id={id} /></AppLayout>;
}

function ProfileEditorLoader({ id }: { id: string }) {
  const { result, reload } = useDeviceData(id, getDeviceProfile, 'CloudGate could not load this device profile.');
  if (result && 'value' in result && result.value) return <DeviceProfileEditor profile={result.value} />;
  return <div className="mx-auto max-w-360">
    <ProfileHeader title="Edit device profile" back={profileHref(id)} backLabel="Back to profile" />
    {result && 'error' in result ? <SectionError message={result.error} retry={reload} /> : <SectionLoading label="Loading device profile" />}
  </div>;
}
