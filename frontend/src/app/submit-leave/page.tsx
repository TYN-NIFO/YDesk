'use client';

import { useSelector } from 'react-redux';
import { useRouter } from 'next/navigation';
import { RootState } from '@/lib/store';
import AuthWrapper from '@/app/components/AuthWrapper';
import LeaveForm from '@/app/components/LeaveForm';

export default function SubmitLeavePage() {
  const router = useRouter();

  const handleSuccess = () => {
    router.push('/employee');
  };

  const handleCancel = () => {
    router.push('/employee');
  };

  return <AuthWrapper><div className="ui-page"><LeaveForm onSuccess={handleSuccess} onCancel={handleCancel} /></div></AuthWrapper>;
}
