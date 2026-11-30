"use client"

import { Sidebar } from "@/components/sidebar"
import { MobileSidebar } from "@/components/mobile-sidebar"
import { DashboardHeader } from "@/components/dashboard-header"
import { PhonesList } from "@/components/phones-list"

export default function PhonesPage() {
  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <MobileSidebar />
      <div className="flex-1 flex flex-col overflow-hidden w-full">
        <DashboardHeader />
        {/* Same spacing as the Email Inboxes page (app/emails/page.tsx). */}
        <main className="flex-1 overflow-y-auto px-4 py-6 space-y-6 lg:px-8 lg:py-8">
          <div>
            <h1 className="text-2xl lg:text-3xl font-bold tracking-tight text-foreground">Phone Numbers</h1>
            <p className="text-sm lg:text-base text-muted-foreground mt-2">
              Manage your programmable phone numbers and SMS messages
            </p>
          </div>
          <PhonesList />
        </main>
      </div>
    </div>
  )
}
