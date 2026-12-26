'use client';

import AuthWrapper from '../components/AuthWrapper';
import ProjectProgress from '../components/ProjectProgress';

// Open to every signed-in user: the list only holds the projects that person may see (the ones they manage, or all for admin and finance).
export default function ProjectsPage() {
  return <AuthWrapper><ProjectProgress /></AuthWrapper>;
}
