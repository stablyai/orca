import { describe, expect, it } from 'vitest'
import { normalizeWecomConfig, parseWecomTaskPage, wecomDocumentId } from './wecom-smartsheet'

const config = {
  url: 'https://doc.weixin.qq.com/smartsheet/s3_tasks',
  sheetTitle: '任务列表',
  titleField: '任务',
  statusField: '状态',
  assigneeField: '负责人',
  descriptionField: '描述'
}

describe('WeCom task records', () => {
  it('maps typed cells while preserving record identity and the next page cursor', () => {
    expect(
      parseWecomTaskPage(
        {
          errcode: 0,
          records: [
            {
              record_id: 'rec_task',
              fields: {
                任务: '修复登录',
                状态: [{ id: 'option_1', text: '进行中' }],
                负责人: [{ userId: 'user_1', userName: '张三' }],
                描述: '登录后返回首页'
              }
            }
          ],
          next_cursor: 'page_2'
        },
        config
      )
    ).toEqual({
      tasks: [
        {
          id: 'rec_task',
          title: '修复登录',
          status: '进行中',
          assignee: '张三',
          description: '登录后返回首页',
          fields: {
            任务: '修复登录',
            状态: '进行中',
            负责人: '张三',
            描述: '登录后返回首页'
          }
        }
      ],
      nextCursor: 'page_2'
    })
    expect(parseWecomTaskPage({ errcode: 0 }, config)).toEqual({ tasks: [], nextCursor: null })
    expect(() => parseWecomTaskPage({ errcode: 851003 }, config)).toThrow('851003')
    expect(() =>
      parseWecomTaskPage(
        {
          errcode: 0,
          records: [{ record_id: 'rec_task', fields: { Wrong: 'Task' } }]
        },
        config
      )
    ).toThrow('Task title column')
  })

  it('accepts smart sheet links only and treats names as data', () => {
    expect(wecomDocumentId(`${config.url}?tab=1`)).toBe('s3_tasks')
    for (const url of [
      'http://doc.weixin.qq.com/smartsheet/s3_tasks',
      'https://doc.weixin.qq.com.evil.test/smartsheet/s3_tasks',
      'https://doc.weixin.qq.com/sheet/s3_tasks',
      'https://user:password@doc.weixin.qq.com/smartsheet/s3_tasks'
    ]) {
      expect(() => wecomDocumentId(url)).toThrow()
    }
    expect(
      normalizeWecomConfig({ ...config, sheetTitle: '任务 $(echo injected)' }).sheetTitle
    ).toBe('任务 $(echo injected)')
    expect(() => normalizeWecomConfig({ ...config, sheetTitle: '任务\n列表' })).toThrow()
  })
})
