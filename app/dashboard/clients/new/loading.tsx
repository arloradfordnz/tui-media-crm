import { FormCard, PageHeader } from '@/components/Skeleton'

// Mirrors app/dashboard/clients/new/page.tsx: back link over "New Client",
// then one card with the website's questions, our own fields and the buttons.
export default function NewClientLoading() {
  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader back />
      <FormCard fields={18} textarea buttons={2} />
    </div>
  )
}
