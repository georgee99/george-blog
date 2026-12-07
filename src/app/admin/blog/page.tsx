import Link from 'next/link'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { AccessDenied } from '@/components/admin-access'
import BlogEditor from '@/components/blog-editor'
import { getAdminSession } from '@/lib/admin-auth'
import { getAllPostTags } from '@/lib/posts'

export const dynamic = 'force-dynamic'

export default async function BlogAdminPage() {
  const session = await auth()
  if (!session?.user) redirect('/admin/login')
  if (!await getAdminSession()) return <AccessDenied />

  return (
    <div className="space-y-8">
      <Link href="/admin" className="text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100">
        &larr; Admin home
      </Link>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Write a blog</h1>
        <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">
          Create a new post, review its Vercel preview, then publish it.
        </p>
      </div>
      <BlogEditor existingTags={getAllPostTags()} />
    </div>
  )
}
