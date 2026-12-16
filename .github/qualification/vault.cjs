// Exercise the same OS vault on the disposable runner using synthetic entries only.
const {app,safeStorage}=require('electron')
const {join,dirname}=require('node:path')
const fs=require('node:fs')
const assert=require('node:assert/strict')
assert.equal(process.env.HOSTED,'github-hosted')
assert.equal(process.env.GITHUB_ACTIONS,'true')
const profile=join(app.getPath('appData'),'zerowall-science')
app.setPath('userData',profile)
app.whenReady().then(()=>{
  assert(safeStorage.isEncryptionAvailable())
  const path=join(profile,'credentials','vault-v9.json')
  const vault=fs.existsSync(path)?JSON.parse(fs.readFileSync(path)):{version:1,entries:{}}
  const key='zerowall.environment.var.zw_fixture'
  const meta='zerowall.environment.meta'
  const get=k=>safeStorage.decryptString(Buffer.from(vault.entries[k],'base64'))
  const put=(k,v)=>vault.entries[k]=safeStorage.encryptString(v).toString('base64')
  if(process.argv.includes('--seed-data')){
    const data=vault.entries[meta]?JSON.parse(get(meta)):{version:1,variables:{}}
    data.variables.ZW_FIXTURE={source:'user'}
    data.deletedNames=[...new Set([...(data.deletedNames??[]),'ZW_REMOVED'])]
    put(meta,JSON.stringify(data))
    put(key,'synthetic value 科研')
    put('zerowall.mcp.qa','synthetic fixture')
    fs.mkdirSync(dirname(path),{recursive:true})
    fs.writeFileSync(path,JSON.stringify(vault))
  }
  assert(get(key)==='synthetic value 科研' && get('zerowall.mcp.qa')==='synthetic fixture')
  const info=JSON.parse(get(meta))
  assert(info.variables.ZW_FIXTURE.source==='user' && info.deletedNames.includes('ZW_REMOVED'))
  app.exit(0)
}).catch(()=>{console.error('Vault fixture failed');app.exit(1)})
