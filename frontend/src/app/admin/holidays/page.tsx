'use client';

import { CalendarDays } from 'lucide-react';
import AuthWrapper from '../../components/AuthWrapper';
import HolidayConfiguration from '../../components/HolidayConfiguration';
import { PageHeading } from '../../components/ui/WorkspaceUI';

// HR and Admin keep the company holiday list. Every calendar (time off, team calendar, timesheet) reads this same list,
// so a change here shows there without anything else to update.
export default function HolidaysPage() {
  return (
    <AuthWrapper allowedRoles={['hr', 'admin']}>
      <div className="ui-page">
        <PageHeading
          title="Holidays"
          icon={CalendarDays}
          description="Add, change or remove company holidays. Calendars and timesheets update for everyone straight away." />
        <HolidayConfiguration />
      </div>
    </AuthWrapper>
  );
}
