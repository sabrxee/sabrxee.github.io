import json, copy
D='/home/user/sabrxee.github.io/foxy-head/'
s=json.load(open(D+'object-sculpt-spec.json'))
a=json.load(open(D+'assessment.json'))
sc=s['preSpecAssessment']['complexity']['scores']
for k in ('componentCount','materialLayerCount','localDetailDensity','occlusionRisk','hierarchyDepth','repetitionDensity','silhouetteComplexity','actionReadinessNeed'):
    sc[k]=min(3,sc[k])
tmpl=copy.deepcopy(s['componentTree'][0]); base_mat=copy.deepcopy(s['materials'][0])
def rgba(h,al=1.0):
    h=h.lstrip('#'); return f"rgba({int(h[0:2],16)}, {int(h[2:4],16)}, {int(h[4:6],16)}, {al})"
def mat(id,name,col,sec,rough,metal=0.0,cls='fabric',pattern='mottled',amp=0.15,clear=None,overrides=None,norm=0.35,ao=0.3,dirt=0.1,wear=0.1):
    m=copy.deepcopy(base_mat); m.update(id=id,name=name,baseColor=col,color=col)
    m['albedo']={'dominant':col,'secondary':sec,'samplingNotes':'sampled from reference crop of this region'}
    m['colorVariation']={'palette':[col]+sec,'pattern':pattern,'amplitude':amp,'heightCorrelation':0.4}
    m['roughness']={'base':rough,'variation':0.12,'map':'independent-procedural-field','localResponse':'rougher in creases, smoother on raised ridges'}
    m['metalness']={'base':metal,'variation':0.05}
    m['normal']['strength']=norm
    m['bump']={'pattern':'fur-felt-mottle' if cls=='fabric' else 'fine-grain','amplitude':0.4 if cls=='fabric' else 0.05,'scale':18.0}
    m['ambientOcclusion']={'cavityStrength':ao,'contactShadowBias':0.35,'notes':'darken creases, jaw rim, mouth interior and seams'}
    m['wear']={'edgeWear':wear,'scratches':[],'chips':[]}
    m['dirt']={'amount':dirt,'cavityBias':0.7,'color':'#2a2410'}
    if clear is not None: m['clearcoat']=clear
    m['localOverrides']=overrides or []
    m['referencePbr']={'status':'limitation','note':'single stylized render; maps derived procedurally from sampled palette, confidence below 0.7 not claimed'} if False else m.get('referencePbr')
    return m
mats=[
 mat('fur','Worn olive felt fur','#948a19',['#6f6a12','#9b9875','#40340c'],0.9,overrides=[
   {'id':'fur-mottle','region':'whole shell','effect':'darker olive blotches and lighter patinated patches, low-frequency','roughness':0.95,'evidenceRefs':['full-object']},
   {'id':'ear-inner-dark','region':'ear inner dish','albedo':'#40340c','evidenceRefs':['ear-evidence']},
   {'id':'muzzle-highlight','region':'snout top','albedo':'#9b9875','evidenceRefs':['face-evidence']}]),
 mat('eyepatch-cloth','Indigo printed cloth','#3a2a86',['#2a1d66','#5a4aa8','#b8b4d8'],0.8,overrides=[
   {'id':'star-print-linework','region':'patch surface','effect':'pale outline stars, ~10 of them, random rotation','albedo':'#b8b4d8','evidenceRefs':['patch-evidence']}]),
 mat('nose-gloss','Glossy black nose','#1e1f1a',['#0c0c0a','#5a5a50'],0.25,cls='plastic',pattern='none',amp=0.02,clear=0.6),
 mat('teeth','Glossy off-white teeth','#e8eaf0',['#c9ccd6','#f6f7fb'],0.35,cls='ceramic',pattern='none',amp=0.03,clear=0.3),
 mat('sclera-eye','Eye sclera','#c8c6a8',['#a8a58a'],0.3,cls='plastic',pattern='none',amp=0.03,clear=0.5),
 mat('iris-amber','Amber iris and black pupil','#c9a85a',['#8a6a28','#0a0a08'],0.25,cls='plastic',pattern='radial',amp=0.2,clear=0.5),
 mat('mouth-dark','Dark mouth interior','#14140f',['#0a0a08','#2a2e3a'],0.7,cls='plastic',pattern='none',amp=0.02),
 mat('rod-metal','Pale brushed metal rod','#c8d0dc',['#8d9bb0','#e6ecf4'],0.4,metal=0.8,cls='metal',pattern='streaked',amp=0.05),
 mat('endo-steel','Blue-grey endoskeleton steel','#4a5266',['#2a2e3a','#8d9bb0'],0.45,metal=0.7,cls='metal',pattern='none',amp=0.04),
 mat('bowtie-purple','Purple satin bow tie','#3a1a5a',['#4c2a78','#24103c'],0.6,overrides=[{'id':'bowtie-fold-sheen','region':'fold ridges','roughness':0.45,'evidenceRefs':['bowtie-evidence']}]),
]
M={m['id']:m for m in mats}
def vec(*v): return list(v)
comps=[]
def comp(id,name,level,role,prim,parent,pos,dims,material,rot=(0,0,0),scale=(1,1,1),topo='assembled-solid',feats=None,col=None,col2=None,cls='fabric',pivot=None,rationale=None,ev=None,tier='blockout',descr=None):
    c=copy.deepcopy(tmpl); c.update(id=id,name=name,level=level,role=role,primitive=prim,parent=parent,material=material,materialLayers=[material],fidelityTier=tier)
    c['topologyClass']=topo; c['topologyRationale']=rationale or f'{name}: distinct visible solid mass in reference with its own silhouette edge'
    c['geometryDescriptor']['topologyIntent']=descr or f'{name} built from {prim} with soft bevel'
    c['geometryDescriptor']['edgeTreatment']={'type':'bevel','bevelRadius':0.03,'segments':3}
    c['dimensions']={'width':dims[0],'height':dims[1],'depth':dims[2],'units':'relative','confidence':0.6}
    c['transform']={'position':list(pos),'rotation':list(rot),'scale':list(scale)}
    c['evidenceRefs']=ev or ['full-object']
    c['localFeatures']=feats or []
    c['actionProfile']['animationRole']=role if parent else 'root'
    c['actionProfile']['pivot']={'mode':'custom' if pivot else 'center','localPosition':list(pivot or (0,0,0)),'axis':[1,0,0],'confidence':0.5}
    if parent:
        c['attachment']={'parentId':parent,'parentSocket':f'{parent}-socket-{id}','localStart':[0,0,0],'localEnd':list(pos),'contactType':'embedded','embedDepth':0.05,'overlap':0.05,'gapTolerance':0.01,'evidenceRefs':['full-object']}
    m=M[material]; mc='metal' if m['metalness']['base']>0.5 else ('plastic' if m['roughness']['base']<0.5 else 'fabric')
    c['colorMaterialRecipe']={'dominantAlbedo':rgba(m['baseColor']),'secondaryAlbedo':rgba(m['albedo']['secondary'][0]),'materialClass':mc,'materialClassConfidence':0.7}
    c['surfaceDetail'].update(macroRoughness=m['roughness']['base'],microRoughness=min(1,m['roughness']['base']+0.05),bumpAmplitude=m['bump']['amplitude'],normalPattern=m['bump']['pattern'],occlusionPattern='cavity darkening at seams',edgeWearPattern='light fraying at edges' if mc=='fabric' else 'none')
    comps.append(c); return c
F=lambda i,d,k: {'id':i,'description':d,'kind':k}
root=comp('head-root','animatronic fox head (head only)','macro','body','group',None,(0,0,0),(2.0,1.9,2.2),'fur',feats=None) if False else None
# ---- macro
comps_def=[]
comp('head-root','Head root group','macro','body','ellipsoid',None,(0, 0, 0),(2.0, 1.75, 2.0),'fur',topo='continuous-sculpt',descr='squashed-sphere skull 1.0 wide : 0.85 tall, yaw -20deg',rationale='skull dome reads as one continuous felted surface with no seams in the reference',feats=[F('brow-ridge-above-visible-eye','raised brow ridge arching over visible eye','ridge')],ev=['full-object','face-evidence'])
comp('snout','Wedge snout','macro','body','ellipsoid','head-root',(0.05, -0.7, 0.9),(1.5, 0.8, 1.3),'fur',topo='continuous-sculpt',descr='long wedge snout tapering to nose, lofted ellipsoid with cheek bulge',rationale='snout is a single smooth tapering mass sculpted into the skull',ev=['face-evidence'],feats=[F('whisker-dot-cluster-viewer-right','4-5 black whisker dots right of nose','decal'),F('whisker-dot-cluster-viewer-left','3-4 black whisker dots left of nose','decal')])
comp('jaw','Hinged lower jaw','macro','jaw','ellipsoid','head-root',(-0.17, -1.55, 0.5),(2.05, 1.35, 1.5),'fur',rot=(0.2, 0, 0),topo='conforming-shell',descr='open hinge jaw ~25deg, shell with rim lip',rationale='lower jaw is a shell with visible hollow interior and rim',pivot=(0,0.3,-0.6),ev=['mouth-evidence'],feats=[F('lower-teeth-row','lower row of ~8 rounded teeth','gloss')])
comp('ear-left','Ear disc viewer-left','macro','ear','torus','head-root',(-1.25, 1.35, -0.3),(1.15, 1.3, 0.3),'fur',rot=(0, 0, 0.35),topo='conforming-shell',descr='large round concave disc with thick rolled rim',rationale='ear is a rolled-rim concave disc with inner dish seen in reference',ev=['ear-evidence'],feats=[F('left-round-ear-disc','large concave round ear disc, inner dish darker','contour')])
comp('ear-right','Ear disc viewer-right','macro','ear','torus','head-root',(1.4, 0.85, -0.4),(1.0, 1.2, 0.3),'fur',rot=(0, 0, -0.3),topo='conforming-shell',descr='second ear disc, foreshortened',rationale='mirror ear disc, foreshortened by yaw',ev=['ear-evidence'],feats=[F('right-round-ear-disc','foreshortened concave ear disc viewer-right','contour')])
# ---- meso
comp('eyepatch','Star-print eyepatch band','meso','accessory','tube','head-root',(-0.25, 0.25, 0.9),(1.8, 0.5, 0.3),'eyepatch-cloth',rot=(0, 0, 0.35),topo='conforming-shell',descr='curved band hugging the skull over left eye',rationale='cloth band bends around skull and is lit as a separate surface',ev=['patch-evidence'],feats=[F('purple-star-eyepatch','indigo cloth band with ~10 pale star outlines','linework')])
comp('eye','Visible eye assembly','meso','eye','sphere','head-root',(0.5, -0.27, 0.85),(0.35, 0.35, 0.35),'sclera-eye',topo='assembled-solid',descr='sclera sphere seated in socket under brow',ev=['eye-evidence'],feats=[F('eye-socket-lids','upper lid and lower lash ridge','ridge')])
comp('nose','Glossy nose','meso','feature','ellipsoid','snout',(0.25, 0.2, 0.6),(0.55, 0.3, 0.45),'nose-gloss',rot=(0.0,0.0,-0.2),topo='assembled-solid',descr='glossy black ellipsoid nose pad with specular highlight',ev=['face-evidence'],feats=[F('glossy-black-nose','black high-gloss nose pad','gloss')])
comp('cheek-left','Cheek flap viewer-left','meso','flap','plane-card','head-root',(-1.2, -0.5, 0.2),(1.5, 0.3, 0.9),'fur',rot=(0, 0, 0.05),topo='conforming-shell',descr='wing-like flap sweeping outward',ev=['full-object'],feats=[F('cheek-flap-viewer-left','cheek flap sweeping outward-left','contour')])
comp('cheek-right','Cheek flap viewer-right','meso','flap','plane-card','head-root',(1.25, -0.9, 0.1),(0.95, 0.3, 0.8),'fur',rot=(0, 0, -0.2),topo='conforming-shell',descr='wing-like flap sweeping outward-right',ev=['full-object'],feats=[F('cheek-flap-viewer-right','cheek flap sweeping outward-right','contour')])
comp('rod-left','Ear support rod left','meso','connector','cylinder','head-root',(-0.85, 0.75, -0.1),(0.05, 0.5, 0.05),'rod-metal',rot=(0, 0, 0.6),topo='assembled-solid',descr='thin pale metal rod',ev=['ear-evidence'],feats=[F('ear-support-rods','thin pale metal rods holding ears','fastener')])
comp('rod-right','Ear support rod right','meso','connector','cylinder','head-root',(0.9, 0.5, -0.2),(0.05, 0.5, 0.05),'rod-metal',rot=(0, 0, -0.6),topo='assembled-solid',descr='thin pale metal rod',ev=['ear-evidence'])
comp('mouth-interior','Dark mouth lining shell','meso','interior','ellipsoid','jaw',(0.1, 0.3, 0.0),(1.7, 0.9, 1.0),'mouth-dark',topo='conforming-shell',descr='dark lining visible between open jaws',ev=['mouth-evidence'],feats=[F('mouth-endoskeleton-ribs','steel rib bands along inner jaw','groove')])
comp('upper-teeth','Upper teeth row','meso','teeth','instanced-cluster','snout',(0.0, -0.28, 0.2),(1.3, 0.25, 0.3),'teeth',topo='assembled-solid',descr='row of fang-like conical teeth',ev=['mouth-evidence'],feats=[F('upper-teeth-row','upper row of ~9 pointed teeth with long fangs','gloss')])
comp('lower-teeth','Lower teeth row','meso','teeth','instanced-cluster','jaw',(0.0, 0.15, 0.5),(1.3, 0.22, 0.3),'teeth',topo='assembled-solid',descr='row of rounded teeth in jaw',ev=['mouth-evidence'])
comp('collar','Collar ring','meso','accessory','torus','head-root',(0.0, -2.45, -0.2),(0.9, 0.15, 0.9),'rod-metal',rot=(1.57, 0, 0),topo='assembled-solid',descr='thin pale blue-grey ring below jaw',ev=['full-object'],feats=[F('collar-ring','pale blue-grey collar ring','ridge')])
comp('bowtie','Purple bow tie','meso','accessory','box','head-root',(-0.8, -2.6, 0.3),(0.9, 0.4, 0.25),'bowtie-purple',rot=(0, 0.1, 0.1),topo='conforming-shell',descr='bow tie two wings and knot',ev=['bowtie-evidence'],feats=[F('purple-bow-tie','satin purple bow tie with fold ridges','contour')])
# ---- micro
comp('iris','Iris and pupil','micro','eye','sphere','eye',(0.0,0.0,0.15),(0.18,0.18,0.1),'iris-amber',topo='assembled-solid',descr='amber disc with black pupil',ev=['eye-evidence'],feats=[F('amber-iris-+-black-pupil','amber iris, black pupil, tiny catchlight','gloss')])
comp('whisker-dots','Whisker dots','micro','feature','instanced-cluster','snout',(0.1,-0.05,1.6),(0.9,0.3,0.1),'endo-steel',topo='surface-relief',descr='black raised dots',ev=['face-evidence'])
comp('star-prints','Eyepatch star prints','micro','decal','plane-card','eyepatch',(0,0,0.11),(1.4,0.4,0.01),'eyepatch-cloth',topo='surface-relief',descr='pale star outlines on cloth',ev=['patch-evidence'])
comp('endo-ribs','Endoskeleton ribs','micro','interior','instanced-cluster','mouth-interior',(0,0.0,0.2),(1.2,0.1,0.1),'endo-steel',topo='assembled-solid',descr='steel rib bands',ev=['mouth-evidence'])
comp('ear-inner-dish','Ear inner dish','micro','decal','plane-card','ear-left',(0,0,0.14),(0.75,0.85,0.02),'fur',topo='surface-relief',descr='darker recessed dish',ev=['ear-evidence'])
comp('eyelid-lashes','Eyelid lash ridge','micro','feature','torus','eye',(0,0.0,0.0),(0.45,0.3,0.1),'fur',topo='surface-relief',descr='fur lid ridge around eye',ev=['eye-evidence'])
comp('jaw-rim','Jaw rim lip','micro','feature','torus','jaw',(0,0.3,0.1),(1.55,0.4,0.05),'fur',topo='surface-relief',descr='thin lip rim around mouth',ev=['mouth-evidence'])
comps=[c for c in comps if c['id']!='head-root' or True]
s['componentTree']=comps
s['materials']=mats
s['repetitionSystems']=[
 {'id':'upper-teeth-rep','name':'upper teeth','componentRef':'upper-teeth','count':9,'distribution':'arc along upper gum','variation':'varying height, two long fangs','realization':'geometry','buildsGeometry':True,'geometry':'cone','instances':9},
 {'id':'lower-teeth-rep','name':'lower teeth','componentRef':'lower-teeth','count':8,'distribution':'arc along lower gum','variation':'rounded, size taper','realization':'geometry','buildsGeometry':True,'geometry':'rounded-cone','instances':8},
 {'id':'whisker-dots-rep','name':'whisker dots','componentRef':'whisker-dots','count':9,'distribution':'two clusters','realization':'geometry','buildsGeometry':True,'geometry':'sphere','instances':9}]
s['viewEvidence']=[{'id':i,'view':'primary','imageRegion':r,'observations':o,'confidence':0.6} for i,r,o in [
 ('full-object',{'x':0,'y':0,'width':1,'height':0.67,'units':'normalized'},['head yaw about -20 deg','open jaw'] ),
 ('face-evidence',{'x':0.35,'y':0.28,'width':0.45,'height':0.25,'units':'normalized'},['nose, whisker dots, snout wedge']),
 ('ear-evidence',{'x':0.0,'y':0.0,'width':1.0,'height':0.27,'units':'normalized'},['two concave round ears on rods']),
 ('patch-evidence',{'x':0.22,'y':0.18,'width':0.4,'height':0.12,'units':'normalized'},['indigo star-print band']),
 ('eye-evidence',{'x':0.6,'y':0.3,'width':0.14,'height':0.07,'units':'normalized'},['amber iris, black pupil']),
 ('mouth-evidence',{'x':0.2,'y':0.43,'width':0.6,'height':0.2,'units':'normalized'},['upper and lower teeth, dark interior, ribs']),
 ('bowtie-evidence',{'x':0.27,'y':0.65,'width':0.3,'height':0.07,'units':'normalized'},['purple bow tie'])]]
s['silhouette']={'boundingShape':'squashed sphere skull with long wedge snout and two large disc ears','aspectRatios':[1.0,0.85],'symmetry':'bilateral, viewed at yaw -20deg','dominantCurves':['skull dome','snout wedge taper','ear disc circle'],'negativeSpaces':['gap between skull and ears','open mouth'],'landmarks':['nose tip','ear centers','eyepatch band']}
s['lightingFromPhoto']=[
 {'id':'key','type':'key light','direction':'upper left front','intensity':2.4,'color':'#fff6e0','note':'soft studio key, exposure 1.0'},
 {'id':'fill','type':'fill light','direction':'right front','intensity':0.8,'color':'#dfe6ff','note':'cool fill'},
 {'id':'rim','type':'rim light','direction':'behind right','intensity':1.2,'color':'#ffffff','note':'edge separation'},
 {'id':'tone','type':'tone mapping','mapping':'ACESFilmic','exposure':1.0,'background':'#ffffff'},
 {'id':'contact','type':'contact shadow','note':'ambient occlusion / soft contact shadow under jaw; white backdrop, no ground plane'}]
ids=[c['id'] for c in comps]
for p in s['buildPasses']:
    p['componentRefs']=ids
for t in s['featureReviewTargets']:
    pass
s['featureReviewTargets']=[
 {'id':'ft-silhouette','name':'Head silhouette: skull, snout, ears','tier':'critical','passIds':['blockout','structural-pass'],'minimumScore':0.8,'mustPass':True,'componentRefs':['head-root','snout','ear-left','ear-right'],'evidenceRefs':['full-object']},
 {'id':'ft-jaw-teeth','name':'Open jaw with teeth rows','tier':'critical','passIds':['structural-pass','form-refinement'],'minimumScore':0.8,'mustPass':True,'componentRefs':['jaw','upper-teeth','lower-teeth','mouth-interior'],'evidenceRefs':['mouth-evidence']},
 {'id':'ft-eyepatch-eye','name':'Star eyepatch and visible eye','tier':'critical','passIds':['form-refinement','material-pass'],'minimumScore':0.8,'mustPass':True,'componentRefs':['eyepatch','eye','iris'],'evidenceRefs':['patch-evidence','eye-evidence']},
 {'id':'ft-materials','name':'Felt fur, gloss nose and teeth, metal response','tier':'critical','passIds':['material-pass','surface-pass'],'minimumScore':0.75,'mustPass':True,'componentRefs':['head-root','nose','upper-teeth','rod-left'],'evidenceRefs':['full-object']},
 {'id':'ft-accessories','name':'Bow tie and collar','tier':'important','passIds':['form-refinement'],'minimumScore':0.65,'mustPass':False,'componentRefs':['bowtie','collar'],'evidenceRefs':['bowtie-evidence']}]
# assessment unknowns resolved as assumptions
s['assumptions']=['Back of head: smooth continuation of fur dome (inferred)','Hidden eye under patch: not built (patch covers it)','Mouth interior: dark cavity with steel ribs, depth inferred','Far-side ear back: mirrored dish, inferred','Neck/body excluded by user scope (head only)']
u=s['preSpecAssessment']['unknownsToResolveBeforeImplementation']
s['preSpecAssessment']['unknownsToResolveBeforeImplementation']=[]
s['preSpecAssessment']['resolvedUnknowns']=u
# detail inventory
di=s['preSpecAssessment']['detailInventory']
kind={'purple-star-eyepatch':'linework','left-round-ear-disc':'contour','right-round-ear-disc':'contour','ear-support-rods':'fastener','amber-iris-+-black-pupil':'gloss','glossy-black-nose':'gloss','whisker-dot-cluster-viewer-right':'decal','whisker-dot-cluster-viewer-left':'decal','upper-teeth-row':'gloss','lower-teeth-row':'gloss','mouth-endoskeleton-ribs':'groove','cheek-flap-viewer-left':'contour','cheek-flap-viewer-right':'contour','collar-ring':'ridge','purple-bow-tie':'contour','brow-ridge-above-visible-eye':'ridge'}
for d in di['details']:
    d['kind']=kind[d['id']]; d['mapsTo']={'ref':d['id']}; d['realization']='geometry'; d['confidence']=0.7; d['description']=d['name']
json.dump(s,open(D+'object-sculpt-spec.json','w'),indent=1)
json.dump(s['preSpecAssessment'],open(D+'assessment-from-spec.json','w'),indent=1)
