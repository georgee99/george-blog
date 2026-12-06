import assert from 'node:assert/strict'
import test from 'node:test'
import { getAllPostTags, getPost, getPostSlugs } from '../posts'
import { tagOptions } from './tags'

test('existing tag suggestions cover post metadata without case-insensitive duplicates', async () => {
  const posts = await Promise.all(getPostSlugs().map(getPost))
  const expected = new Set(posts.flatMap((post) => post?.meta.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean))
  const tags = getAllPostTags()
  assert.deepEqual(new Set(tags.map((tag) => tag.toLowerCase())), expected)
  assert.equal(tags.length, expected.size)
})

test('tag options retain selected custom tags and collapse case variants', () => {
  assert.deepEqual(tagOptions(['coding', 'Tech'], ['tech', 'new tag']), ['coding', 'new tag', 'tech'])
})
