const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context=vm.createContext({});vm.runInContext(fs.readFileSync('app/static/js/itemFieldUnits.js','utf8').replaceAll('export ',''),context);

test('проценты сохраняют прежние игровые доли и множители, включая ноль и значения выше ста',()=>{
 for(const [stored,shown] of [[.275,27.5],[.0625,6.25],[1.5,150],[.65,65],[0,0],[1,100]]){
  assert.equal(context.toPercentInput(stored),shown);
  assert.equal(context.fromPercentInput(shown,stored),stored);
 }
 assert.equal(context.fromPercentInput(75),.75);
 const precise=.12345678912345678;
 assert.equal(context.fromPercentInput(context.toPercentInput(precise),precise),precise);
 assert.match(context.percentFieldLabel('flash_protection'),/Сила ослепления.*%/);
 assert.match(context.percentFieldLabel('patient_infection_multiplier'),/Риск заражения.*%/);
});

test('редактор расходника показывает и сохраняет проценты во вложенных свойствах и повторных дозах',async()=>{
 const {renderConsumableProfileTree}=await import('../app/static/js/consumableProfileEditor.js');
 class Element{constructor(tag){this.tag=tag;this.children=[];}appendChild(child){child.parent=this;this.children.push(child);}replaceChildren(){this.children=[];}remove(){this.parent.children=this.parent.children.filter(x=>x!==this);}setAttribute(name,value){this[name]=value;}}
 const previous=global.document;global.document={createElement:tag=>new Element(tag)};
 try{
  const root=new Element('div'),profile={direct:{requires_water_fraction:.5,rest_heal_multiplier:2},addiction:{multipliers:{2:1.5}}};
  renderConsumableProfileTree(root,profile);const all=node=>[node,...node.children.flatMap(all)];
  const water=all(root).find(node=>node['aria-label']==='Вода для применения, % бутылки');
  assert.equal(water.value,50);water.value='25';water.onchange();assert.equal(profile.direct.requires_water_fraction,.25);
  const dose=all(root).find(node=>node['aria-label']==='Доза 2 · сила, % от обычной');
  assert.equal(dose.value,150);dose.value='200';dose.onchange();assert.equal(profile.addiction.multipliers[2],2);
 }finally{global.document=previous;}
});
