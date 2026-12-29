'use client';

import { useSelector } from 'react-redux';
import { useRouter } from 'next/navigation';
import { RootState } from '@/lib/store';
import AuthWrapper from '@/app/components/AuthWrapper';
import LeaveForm from '@/app/components/LeaveForm';

export default function SubmitLeavePage() {
  const router = useRouter();

  // Open the Leaves tab on the month of the request, so the person sees it.
  const handleSuccess = (startDate: string) => {
    router.push(`/employee?leaves=${startDate.slice(0, 7)}`);
  };

  const handleCancel = () => {
    router.push('/employee');
  };

  return <AuthWrapper><div className="ui-page"><LeaveForm onSuccess={handleSuccess} onCancel={handleCancel} /></div></AuthWrapper>;
}
