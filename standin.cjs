const [agent,name,scenario]=process.argv.slice(2)
if(!['claude','codex','antigravity'].includes(agent))throw Error('unknown agent')
const account=name+'@example.invalid'
console.log(JSON.stringify({account,rejection:scenario==='refused-side'?'notSignedIn':undefined,limit:name==='A'||name==='B'&&scenario==='twice',text:'answer '+name}))
